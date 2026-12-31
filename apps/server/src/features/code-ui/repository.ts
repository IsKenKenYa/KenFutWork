import {
  type AdditionalDirectory,
  type CodeExecutionScope,
  type GroupMember,
  zcodeUiProtocol as protocol,
  type SandboxMode,
  type StreamEvent,
  streamEventSchema,
} from "@kenfutwork/shared";
// 本模块所有喂给 `::jsonb` 参数的值一律走 jsonbSafeStringify：命令输出/模型文本/
// 文件内容都可能带 U+0000（Windows 上 UTF-16LE 输出被按 UTF-8 解码即每字符后跟一个），
// JSON.stringify 会把它转义成字面量 `\u0000`，Postgres 的 jsonb 直接拒绝
// （unsupported Unicode escape sequence）→ 整轮 run 被 run_failed 终结（《未做需求》#13）。
import { jsonbSafeStringify } from "../../utils/text-sanitize.js";
import { INTERRUPTED_RUN_MESSAGE } from "../agent-runs/reconcile.js";
import { createGoalService, type GoalService } from "../goals/service.js";
import type {
  InstanceSqlClient,
  PersistenceService,
  SqlRow,
} from "../persistence/types.js";
import {
  type CodeUiConversationState,
  createCodeUiConversation,
} from "./conversation.js";
import {
  createHistoryPreparations,
  publishHistoryPreparation,
} from "./history-preparation.js";
import {
  type CodeInputSettlement,
  pauseInterruptedQueue,
} from "./queue-control.js";
import { codeUiRunHasStopIntent, codeUiRunOutcome } from "./run-outcome.js";
import { createTaskArchiveOperations } from "./task-archive-operations.js";
import { createTaskPinOperations } from "./task-pin-operations.js";
import { createTaskUnreadOperations } from "./task-unread-operations.js";
import { freezeWorkContext, workContextForRun } from "./work-context.js";

export type CodeUiSessionRecord = SqlRow & {
  id: string;
  instance_id: string;
  project_id: string;
  root_directory: string | null;
  additional_directories: AdditionalDirectory[] | null;
  sandbox_mode: SandboxMode;
  scope_generation: number | string;
  branch_generation: number | string;
  execution_state: "ready" | "revoking" | "failed";
  chat_session_id: string | null;
  root_session_id: string;
  parent_session_id: string | null;
  parent_tool_call_id: string | null;
  conversation_kind?: "single" | "group";
  agent_ref?: string | null;
  group_members?: GroupMember[];
  state: CodeUiConversationState | null;
  revision: string | number;
  active_run_id: string | null;
  archived: boolean;
  pinned: boolean;
  pin_revision: number | string;
  unread_at: number | string | null;
  last_unread_at: number | string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

export class CodeUiRepositoryError extends Error {
  constructor(
    readonly code: "not_found" | "revision_conflict" | "command_conflict",
    message: string,
  ) {
    super(message);
  }
}

export function codeUiTaskControlRejection(
  root: CodeUiSessionRecord,
  envelope: protocol.CommandEnvelope,
): protocol.CommandAck | null {
  const observed = envelope.taskControl;
  if (
    (!observed &&
      !["sendText", "stop", "renameSession"].includes(envelope.type)) ||
    (observed?.projectId === root.project_id &&
      observed.branchGeneration === Number(root.branch_generation))
  )
    return null;
  const snapshot = root.state?.snapshots.find(
    (entry) => entry.sessionId === root.id,
  );
  if (!snapshot)
    throw new CodeUiRepositoryError("not_found", "Task 根快照不存在。");
  return {
    commandId: envelope.commandId,
    status: observed ? "stale" : "rejected",
    reasonCode: observed
      ? "proto.staleTaskControl"
      : "proto.missingTaskControl",
    message: "会话已改变，请刷新后重试。",
    revisionAtDecision: snapshot.revision,
  };
}

/** 提交结果不能确认时，准备者不得把异常当作“未发表”而删除外部资源。 */
export class CodeUiCommandOutcomeUnknownError extends CodeUiRepositoryError {
  constructor() {
    super(
      "command_conflict",
      "命令发表结果尚未确认；保留准备资源，请重新连接后查看持久状态。",
    );
  }
}

type CreationCommand = {
  clientId: string;
  commandId: string;
  fingerprint: string;
};
async function readCreationReceipt(
  scoped: InstanceSqlClient,
  projectId: string,
  command: CreationCommand,
) {
  const previous = await scoped.queryOne<
    SqlRow & {
      parameter_fingerprint: string | null;
      ack: protocol.CommandAck | null;
      status: string;
      session_id: string;
    }
  >(
    "select parameter_fingerprint, ack, status, session_id from public.code_ui_commands where instance_id=:instance and client_id=$1 and command_id=$2",
    [command.clientId, command.commandId],
  );
  if (!previous) return null;
  if (previous.status === "deleted")
    throw new CodeUiRepositoryError("not_found", "命令所属会话已删除");
  const owner = await scoped.queryOne<SqlRow & { id: string }>(
    "select id from public.code_ui_sessions where instance_id=:instance and id=$1 and project_id=$2 and parent_session_id is null and deleted_at is null",
    [previous.session_id, projectId],
  );
  if (!owner)
    throw new CodeUiRepositoryError(
      "command_conflict",
      "创建回执不属于当前项目或会话。",
    );
  if (previous.parameter_fingerprint !== command.fingerprint)
    throw new CodeUiRepositoryError(
      "command_conflict",
      "同一命令键不能提交不同参数",
    );
  if (!previous.ack)
    throw new CodeUiRepositoryError("command_conflict", "命令尚未完成");
  const ack = protocol.commandAckSchema.parse({
    ...previous.ack,
    status: previous.ack.status === "failed" ? "failed" : "duplicate",
  });
  if (ack.result?.type !== "createSession" || ack.result.sessionId !== owner.id)
    throw new CodeUiRepositoryError(
      "command_conflict",
      "创建命令回执与会话身份不一致。",
    );
  return ack;
}

async function readPreparedCommandAck(
  persistence: PersistenceService,
  instanceId: string,
  envelope: protocol.CommandEnvelope,
  fingerprint: string,
) {
  return persistence.transaction(async (tx) => {
    const scoped = tx.forInstance(instanceId);
    // 与发表事务同一根锁，等其COMMIT/ROLLBACK终态，不能用旧MVCC pending判断未发表。
    await scoped.query(
      "select id from public.code_ui_sessions where instance_id=:instance and id=$1 for update",
      [envelope.sessionId],
    );
    const row = await scoped.queryOne<
      SqlRow & {
        parameter_fingerprint: string | null;
        ack: protocol.CommandAck | null;
      }
    >(
      "select parameter_fingerprint, ack from public.code_ui_commands where instance_id=:instance and client_id=$1 and command_id=$2 for update",
      [envelope.clientId, envelope.commandId],
    );
    if (row?.parameter_fingerprint !== fingerprint)
      throw new CodeUiCommandOutcomeUnknownError();
    return row.ack ? protocol.commandAckSchema.parse(row.ack) : null;
  });
}

export interface CodeUiHumanPreferencesWriteOptions {
  referencedProjectIds?: readonly string[];
  removeKeys?: readonly string[];
}

export interface CodeUiRootInsert {
  sessionId: string;
  projectId: string;
  scope: CodeExecutionScope;
  createdByClientId: string | null;
  threadId: string;
  agentRef?: string | null;
  state: CodeUiConversationState;
  /** 仅关联已准备私有资源的SQL事实，与根Task/state/ACK同事务；禁止外部I/O。 */
  publishArtifacts?: (scoped: InstanceSqlClient) => Promise<void>;
}

type ChildSessionIndex = {
  childSessionId: string;
  parentSessionId: string;
  parentToolCallId: string;
};

function childSessionIndexes(rootId: string, state: CodeUiConversationState) {
  const snapshots = new Map<string, protocol.ConversationSnapshot>();
  const duplicates = new Set<string>();
  for (const snapshot of state.snapshots) {
    if (snapshots.has(snapshot.sessionId)) duplicates.add(snapshot.sessionId);
    snapshots.set(snapshot.sessionId, snapshot);
  }
  const indexes = new Map<string, ChildSessionIndex>();
  const dispatches = new Map<string, string>();
  // 历史截断仍保留离线子转录；只物化根通过实际派发行可达的子索引。
  const parents = [rootId];
  for (const parentSessionId of parents) {
    const snapshot = snapshots.get(parentSessionId);
    if (!snapshot || duplicates.has(parentSessionId))
      throw new CodeUiRepositoryError(
        "command_conflict",
        "子会话归属图缺少唯一的父快照，未保存会话索引。",
      );
    for (const row of snapshot.rows.window) {
      if (row.kind !== "subagent" || !row.childSessionId) continue;
      if (!row.parentToolCallId || !snapshots.has(row.childSessionId))
        throw new CodeUiRepositoryError(
          "command_conflict",
          "子会话派发身份或独立转录缺失，未保存会话索引。",
        );
      const previous = indexes.get(row.childSessionId);
      if (
        row.childSessionId === rootId ||
        (previous &&
          (previous.parentSessionId !== parentSessionId ||
            previous.parentToolCallId !== row.parentToolCallId))
      )
        throw new CodeUiRepositoryError(
          "command_conflict",
          "子会话关联包含循环或冲突的父归属，未保存会话索引。",
        );
      const key = JSON.stringify([parentSessionId, row.parentToolCallId]);
      const dispatched = dispatches.get(key);
      if (dispatched && dispatched !== row.childSessionId)
        throw new CodeUiRepositoryError(
          "command_conflict",
          "同一父工具派发关联了多个子会话，未保存会话索引。",
        );
      dispatches.set(key, row.childSessionId);
      if (previous) continue;
      indexes.set(row.childSessionId, {
        childSessionId: row.childSessionId,
        parentSessionId,
        parentToolCallId: row.parentToolCallId,
      });
      parents.push(row.childSessionId);
    }
  }
  return [...indexes.values()];
}

async function writeChildSessionIndexes(
  scoped: InstanceSqlClient,
  root: CodeUiSessionRecord,
  state: CodeUiConversationState,
) {
  for (const child of childSessionIndexes(root.id, state)) {
    const inserted = await scoped.queryOne<SqlRow & { id: string }>(
      `insert into public.code_ui_sessions (id, instance_id, project_id, root_session_id, parent_session_id, parent_tool_call_id, root_directory, additional_directories, sandbox_mode, scope_generation, execution_state, branch_generation)
       values ($1, :instance, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11) on conflict do nothing returning id`,
      [
        child.childSessionId,
        root.project_id,
        root.id,
        child.parentSessionId,
        child.parentToolCallId,
        root.root_directory,
        jsonbSafeStringify(root.additional_directories),
        root.sandbox_mode,
        root.scope_generation,
        root.execution_state,
        root.branch_generation,
      ],
    );
    if (inserted) continue;
    const existing = await scoped.queryOne<CodeUiSessionRecord>(
      "select * from public.code_ui_sessions where instance_id=:instance and id=$1 for update",
      [child.childSessionId],
    );
    if (
      !existing ||
      existing.deleted_at ||
      existing.project_id !== root.project_id ||
      existing.root_session_id !== root.id ||
      existing.parent_session_id !== child.parentSessionId ||
      existing.parent_tool_call_id !== child.parentToolCallId
    )
      throw new CodeUiRepositoryError(
        "command_conflict",
        "子会话索引已属于其他 Task、Project 或派发，不能复用旧归属。",
      );
  }
}

async function insertRoot(scoped: InstanceSqlClient, input: CodeUiRootInsert) {
  await scoped.execute(
    `insert into public.chat_sessions (id, instance_id, project_id, mode, created_by_client_id, thread_id)
     values ($1::uuid, :instance, $2::uuid, 'code', $3::uuid, $4::text)`,
    [input.sessionId, input.projectId, input.createdByClientId, input.threadId],
  );
  const root = await scoped.queryOne<CodeUiSessionRecord>(
    `insert into public.code_ui_sessions (id, instance_id, project_id, chat_session_id, root_session_id, state, agent_ref, root_directory, additional_directories, sandbox_mode, scope_generation)
     values ($1, :instance, $2, $1, $1, $3::jsonb, $4, $5, $6::jsonb, $7, $8) returning *`,
    [
      input.sessionId,
      input.projectId,
      jsonbSafeStringify(input.state),
      input.agentRef ?? null,
      input.scope.rootDirectory,
      jsonbSafeStringify(input.scope.additionalDirectories),
      input.scope.sandboxMode,
      input.scope.generation,
    ],
  );
  if (!root)
    throw new CodeUiRepositoryError("not_found", "新根 Task 未生成持久索引。");
  await scoped.execute(
    "UPDATE langgraph.thread_owners SET root_task_id=$1,updated_at=now() WHERE instance_id=:instance AND thread_id=$2 AND root_task_id IS NULL AND status='active'",
    [input.sessionId, input.threadId],
  );
  await writeChildSessionIndexes(scoped, root, input.state);
  return root;
}

async function writeState(
  scoped: InstanceSqlClient,
  root: CodeUiSessionRecord,
  state: CodeUiConversationState,
  activeRunId: string | null,
  updateActivity = true,
) {
  // 同一Task锁内按持久bit迁移推进epoch；普通流事件/usage不改变批准代际。
  const previousPlan =
    root.state?.snapshots.find((entry) => entry.sessionId === root.id)?.config
      .planEnabled === true;
  const currentPlan =
    state.snapshots.find((entry) => entry.sessionId === root.id)?.config
      .planEnabled === true;
  state.planningEpoch =
    (root.state?.planningEpoch ?? 0) + (previousPlan === currentPlan ? 0 : 1);
  const statement = updateActivity
    ? `update public.code_ui_sessions set state = $2::jsonb, revision = revision + 1, active_run_id = $3, updated_at = now()
      where instance_id = :instance and id = $1 and deleted_at is null`
    : `update public.code_ui_sessions set state = $2::jsonb, revision = revision + 1, active_run_id = $3
      where instance_id = :instance and id = $1 and deleted_at is null`;
  await scoped.execute(statement, [
    root.id,
    jsonbSafeStringify(state),
    activeRunId,
  ]);
  await writeChildSessionIndexes(scoped, root, state);
}

async function lockRoot(scoped: InstanceSqlClient, sessionId: string) {
  const root = await scoped.queryOne<CodeUiSessionRecord>(
    "select * from public.code_ui_sessions where instance_id = :instance and id = $1 and parent_session_id is null and deleted_at is null for update",
    [sessionId],
  );
  if (!root?.state)
    throw new CodeUiRepositoryError("not_found", "Code 根会话已删除或不存在");
  return root;
}

async function writeScopeCommandAck(
  scoped: InstanceSqlClient,
  envelope: protocol.CommandEnvelope,
  ack: protocol.CommandAck,
) {
  return scoped.execute(
    `update public.code_ui_commands set ack = $3::jsonb, status = 'accepted'
      where instance_id = :instance and client_id = $1 and command_id = $2 and status = 'pending'`,
    [envelope.clientId, envelope.commandId, jsonbSafeStringify(ack)],
  );
}

async function claimScopeCommand(
  scoped: InstanceSqlClient,
  envelope: protocol.CommandEnvelope,
  fingerprint: string,
) {
  await scoped.query(
    "select pg_advisory_xact_lock(hashtextextended(:instance::text || '/' || $1 || '/' || $2, 0))",
    [envelope.clientId, envelope.commandId],
  );
  const previous = await scoped.queryOne<
    SqlRow & {
      parameter_fingerprint: string | null;
      ack: protocol.CommandAck | null;
      status: string;
    }
  >(
    "select parameter_fingerprint, ack, status from public.code_ui_commands where instance_id = :instance and client_id = $1 and command_id = $2",
    [envelope.clientId, envelope.commandId],
  );
  if (previous) {
    if (previous.status === "deleted")
      throw new CodeUiRepositoryError("not_found", "命令所属 Task 已删除");
    if (previous.parameter_fingerprint !== fingerprint)
      throw new CodeUiRepositoryError(
        "command_conflict",
        "同一命令键不能提交不同参数",
      );
    if (!previous.ack)
      throw new CodeUiRepositoryError(
        "command_conflict",
        "授权变更尚未完成，请查询命令状态",
      );
    return {
      ack: protocol.commandAckSchema.parse({
        ...previous.ack,
        status: "duplicate",
      }),
      root: null,
    };
  }
  const root = await lockRoot(scoped, envelope.sessionId!);
  // 停止只取消已有运行。权限切换中仍按项目、分支和目标身份核验。
  if (
    (envelope.type === "stop" || envelope.type === "cancelBackgroundWork") &&
    (root.archived || !(await lockActiveProject(scoped, root)))
  )
    throw new CodeUiRepositoryError("not_found", "项目或任务已归档");
  await scoped.execute(
    `insert into public.code_ui_commands (instance_id, client_id, command_id, session_id, parameter_fingerprint, status)
     values (:instance, $1, $2, $3, $4, 'pending')`,
    [envelope.clientId, envelope.commandId, root.id, fingerprint],
  );
  const rejectedControl = codeUiTaskControlRejection(root, envelope);
  if (rejectedControl) {
    const written = await writeScopeCommandAck(
      scoped,
      envelope,
      rejectedControl,
    );
    if (written !== 1)
      throw new CodeUiRepositoryError(
        "command_conflict",
        "操作回执未保存，请重新连接。",
      );
    return { root: null, ack: rejectedControl };
  }
  return { root, ack: null };
}

async function lockActiveProject(
  scoped: InstanceSqlClient,
  root: CodeUiSessionRecord,
) {
  return scoped.queryOne<
    SqlRow & { id: string; enabled_modes: Array<"code" | "design"> }
  >(
    "select id,enabled_modes from public.projects where instance_id=:instance and id=$1 and enabled_modes && array['code','design']::text[] and archived_at is null for share",
    [root.project_id],
  );
}

/** 工作区隔离、事务内根会话锁；子会话索引只指向同一权威聚合状态。 */
export function createCodeUiRepository(
  persistence: PersistenceService,
  goals: GoalService = createGoalService(),
) {
  return {
    preparations: createHistoryPreparations(persistence),
    taskArchives: createTaskArchiveOperations(persistence),
    taskUnread: createTaskUnreadOperations(persistence),
    taskPins: createTaskPinOperations(persistence),
    async recoverRuntimeInputs(owner: {
      hostId: string;
      runtimeId: string;
    }): Promise<void> {
      // 启动恢复跨工作区，但仅匹配该宿主私有owner；调用者先取得TaskWork宿主排他锁。
      const recoverableGoalStates = ["active", "verifying", "notSatisfied"];
      const candidates = await persistence.query<
        Pick<CodeUiSessionRecord, "id" | "instance_id">
      >(
        `select id, instance_id from public.code_ui_sessions where parent_session_id is null and deleted_at is null
          and ((state->'inputOwner'->>'hostId' = $1 and state->'inputOwner'->>'runtimeId' <> $2)
            or (execution_state = 'revoking' and state->'scopeUpdate'->>'hostId' = $1))`,
        [owner.hostId, owner.runtimeId],
      );
      for (const candidate of candidates)
        await persistence.transaction(async (transaction) => {
          const scoped = transaction.forInstance(candidate.instance_id);
          const root = await lockRoot(scoped, candidate.id);
          // 在同一会话锁内核对中断的权限修改，归档、移动和文件恢复也会使用 revoking。
          const update = root.state!.scopeUpdate;
          if (
            root.execution_state === "revoking" &&
            update?.hostId === owner.hostId &&
            update.generation === Number(root.scope_generation)
          ) {
            await scoped.execute(
              `update public.code_ui_sessions set execution_state = 'failed', state = state - 'scopeUpdate'
                where instance_id = :instance and id = $1`,
              [root.id],
            );
            root.execution_state = "failed";
            delete root.state!.scopeUpdate;
          }
          if (
            root.state!.inputOwner?.hostId !== owner.hostId ||
            root.state!.inputOwner.runtimeId === owner.runtimeId
          )
            return;
          const abandoned =
            root.state!.inputs?.filter((record) =>
              ["active", "queued", "reserved"].includes(record.status),
            ) ?? [];
          const snapshot = root.state!.snapshots.find(
            (entry) => entry.sessionId === root.id,
          )!;
          const interrupted =
            root.active_run_id !== null ||
            abandoned.length > 0 ||
            snapshot.queue.items.length > 0 ||
            snapshot.pendingCommands.length > 0;
          const previousGoal = root.state!.goalRecord;
          if (
            !interrupted &&
            (!previousGoal ||
              !recoverableGoalStates.includes(previousGoal.status))
          )
            return;
          const host = createCodeUiConversation({
            goals,
            sessionId: root.id,
            workspacePath: root.root_directory!,
            config: snapshot.config,
            state: root.state!,
          });
          const lostRunId =
            root.active_run_id &&
            codeUiRunOutcome(root.state, root.active_run_id) === "active" &&
            !codeUiRunHasStopIntent(root.state, root.active_run_id)
              ? root.active_run_id
              : null;
          if (root.active_run_id)
            host.recordEvent({
              type: "run.failed",
              runId: root.active_run_id,
              timestamp: new Date().toISOString(),
              error: { code: "run_failed", message: INTERRUPTED_RUN_MESSAGE },
            });
          const goal = host.getGoal();
          if (goal && recoverableGoalStates.includes(goal.status))
            host.setGoal(
              goals.recover(goal, new Date(root.updated_at).getTime()),
              root.state!.goalModel,
            );
          const state = host.exportState();
          // 同一宿主的排他恢复只记录本次确实丢失的活跃Run，不补写旧终态。
          if (lostRunId)
            state.hostShutdownRuns = [
              ...new Set([...(state.hostShutdownRuns ?? []), lostRunId]),
            ];
          const current = state.snapshots.find(
            (entry) => entry.sessionId === root.id,
          )!;
          if (interrupted) {
            current.queue.items = [];
            pauseInterruptedQueue(current.queue, "error");
            current.inputRouting = { mode: "startNow" };
            current.pendingCommands = [];
            current.seq += 1;
            current.revision += 1;
          }
          for (const record of state.inputs ?? [])
            if (
              record.status === "queued" ||
              abandoned.some((input) => input.runId === record.runId)
            )
              record.status = "discarded";
          state.inputOwner = { ...owner };
          await writeState(scoped, root, state, null);
          for (const record of abandoned) {
            const ack: protocol.CommandAck = {
              commandId: record.intent.sourceCommandId,
              status: "failed",
              reasonCode: "fault.command.inputDiscardedOnRestart",
              message: "执行宿主已重启，输入未自动重放；请确认后重新提交。",
              revisionAtDecision: current.revision,
              result: {
                type: "inputDisposition",
                delivery: record.intent.delivery.admitted,
              },
            };
            await scoped.execute(
              `update public.code_ui_commands set status = 'failed',
               ack = case when ack->'result'->>'type' = 'createSession'
                 then jsonb_set($4::jsonb, '{result}', ack->'result')
                 else $4::jsonb end
               where instance_id = :instance and session_id = $1 and client_id = $2 and command_id = $3 and status = 'accepted'`,
              [
                root.id,
                record.intent.clientId,
                record.intent.sourceCommandId,
                jsonbSafeStringify(ack),
              ],
            );
          }
        });
    },
    async readHumanPreferences(
      instanceId: string,
    ): Promise<Record<string, unknown>> {
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<{ code_ui_preferences: Record<string, unknown> }>(
          "select code_ui_preferences from public.instance_settings where instance_id = :instance",
        );
      return row?.code_ui_preferences ?? {};
    },
    async updateHumanPreferences(
      instanceId: string,
      patch: Record<string, unknown>,
      options: CodeUiHumanPreferencesWriteOptions = {},
    ): Promise<boolean> {
      const referencedProjectIds = [
        ...new Set(options.referencedProjectIds ?? []),
      ].sort();
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<{ instance_id: string }>(
          `with live_projects as (
           select id from public.projects where instance_id=:instance and enabled_modes && array['code','design']::text[]
             and archived_at is null and id=any($3::uuid[]) order by id for share
         )
         insert into public.instance_settings (instance_id,code_ui_preferences)
         select :instance,$1::jsonb - $2::text[]
         where (select count(*) from live_projects)=cardinality($3::uuid[])
         on conflict (instance_id) do update set
           code_ui_preferences=(instance_settings.code_ui_preferences || excluded.code_ui_preferences) - $2::text[]
         returning instance_id`,
          [
            jsonbSafeStringify(patch),
            options.removeKeys ?? [],
            referencedProjectIds,
          ],
        );
      return row !== null;
    },
    async beginRewindTask(
      instanceId: string,
      taskId: string,
      expectedScopeGeneration: number,
      guard?: Pick<
        protocol.V4ConversationFileChangesParams,
        "baseRevision" | "baseLogEpoch"
      >,
    ) {
      return persistence.transaction(async (transaction) => {
        const scoped = transaction.forInstance(instanceId);
        const root = await lockRoot(scoped, taskId);
        const snapshot = root.state!.snapshots.find(
          (entry) => entry.sessionId === root.id,
        );
        if (
          guard &&
          (snapshot?.revision !== guard.baseRevision ||
            snapshot.logEpoch !== guard.baseLogEpoch)
        )
          throw new CodeUiRepositoryError(
            "revision_conflict",
            "会话在恢复准备期间更新，请重新获取预览。",
          );
        if (
          root.archived ||
          root.execution_state !== "ready" ||
          Number(root.scope_generation) !== expectedScopeGeneration
        )
          throw new CodeUiRepositoryError(
            "revision_conflict",
            "Task 已关闭或工作域改变，请重新获取恢复预览",
          );
        await scoped.execute(
          `update public.code_ui_sessions set execution_state = 'revoking', scope_generation = scope_generation + 1, branch_generation = branch_generation + 1
          where instance_id = :instance and root_session_id = $1 and deleted_at is null`,
          [taskId],
        );
        return expectedScopeGeneration + 1;
      });
    },
    async finishRewindTask(
      instanceId: string,
      taskId: string,
      expectedGeneration: number,
      state: CodeUiConversationState,
      activeRunId: string | null = null,
    ) {
      return persistence.transaction(async (transaction) => {
        const scoped = transaction.forInstance(instanceId);
        const root = await lockRoot(scoped, taskId);
        if (
          root.execution_state !== "revoking" ||
          Number(root.scope_generation) !== expectedGeneration
        )
          throw new CodeUiRepositoryError(
            "revision_conflict",
            "Task 代际在恢复准备期间改变",
          );
        await writeState(scoped, root, state, activeRunId);
        await scoped.execute(
          `update public.code_ui_sessions set execution_state = 'ready'
          where instance_id = :instance and root_session_id = $1 and execution_state = 'revoking' and scope_generation = $2 and deleted_at is null`,
          [taskId, expectedGeneration],
        );
      });
    },
    async beginCloseTask(instanceId: string, taskId: string) {
      return persistence.transaction(async (transaction) => {
        const scoped = transaction.forInstance(instanceId);
        await scoped.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('harness-instance:' || :instance::text,0))",
        );
        const root = await lockRoot(scoped, taskId);
        if (root.execution_state === "revoking")
          throw new CodeUiRepositoryError(
            "revision_conflict",
            "Task已经在关闭，请等待本次关闭完成。",
          );
        const changed = await scoped.execute(
          `update public.code_ui_sessions set execution_state = 'revoking',
                scope_generation = scope_generation + 1, branch_generation = branch_generation + 1
          where instance_id = :instance and root_session_id = $1 and deleted_at is null`,
          [taskId],
        );
        if (changed === 0)
          throw new CodeUiRepositoryError(
            "not_found",
            "Task 已删除或不属于当前工作区",
          );
        return Number(root.scope_generation) + 1;
      });
    },
    async failCloseTask(
      instanceId: string,
      taskId: string,
      expectedGeneration?: number,
    ) {
      await persistence.forInstance(instanceId).execute(
        `update public.code_ui_sessions set execution_state = 'failed'
          where instance_id = :instance and root_session_id = $1 and execution_state = 'revoking'${expectedGeneration !== undefined ? " and scope_generation = $2" : ""}`,
        [
          taskId,
          ...(expectedGeneration !== undefined ? [expectedGeneration] : []),
        ],
      );
    },
    async advanceBranch(
      instanceId: string,
      taskId: string,
      expectedBranchGeneration: number,
    ) {
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<SqlRow & { branch_generation: number | string }>(
          `update public.code_ui_sessions set branch_generation = branch_generation + 1
          where instance_id = :instance and id = $1 and branch_generation = $2
            and parent_session_id is null and deleted_at is null
          returning branch_generation`,
          [taskId, expectedBranchGeneration],
        );
      if (!row)
        throw new CodeUiRepositoryError(
          "revision_conflict",
          "Task 分支已改变或已删除，拒绝旧分支操作",
        );
      return Number(row.branch_generation);
    },
    async readCreationCommand(
      instanceId: string,
      projectId: string,
      command: CreationCommand,
    ) {
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        await scoped.query(
          "select pg_advisory_xact_lock(hashtextextended(:instance::text || '/' || $1 || '/' || $2, 0))",
          [command.clientId, command.commandId],
        );
        return readCreationReceipt(scoped, projectId, command);
      });
    },
    async createRoot(
      instanceId: string,
      input: {
        sessionId: string;
        projectId: string;
        scope: CodeExecutionScope;
        createdByClientId: string | null;
        threadId: string;
        agentRef?: string | null;
        state: CodeUiConversationState;
        command: { clientId: string; commandId: string; fingerprint: string };
        initializeInput?: (root: CodeUiSessionRecord) => {
          state: CodeUiConversationState;
          activeRunId: string;
          inputId: string;
        };
      },
    ) {
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        await scoped.query(
          "SELECT pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || :instance::text,0))",
        );
        // 固定散列种子仅为 SQL 锁键算法，非运行时限额。命令键由原客户端生成，重试不变。
        await scoped.query(
          "select pg_advisory_xact_lock(hashtextextended(:instance::text || '/' || $1 || '/' || $2, 0))",
          [input.command.clientId, input.command.commandId],
        );
        const previous = await readCreationReceipt(
          scoped,
          input.projectId,
          input.command,
        );
        if (previous) return previous;
        const project = await scoped.queryOne<
          SqlRow & {
            id: string;
            additional_directories: CodeExecutionScope["additionalDirectories"];
          }
        >(
          `select id,additional_directories from public.projects
           where instance_id = :instance and id = $1 and $2 = any(enabled_modes)
             and archived_at is null and archive_state = 'open'
           for update`,
          [
            input.projectId,
            freezeWorkContext(input.state.initialWorkContext).preset,
          ],
        );
        if (
          !project ||
          input.scope.instanceId !== instanceId ||
          input.scope.projectId !== project.id ||
          input.scope.taskId !== input.sessionId
        ) {
          throw new CodeUiRepositoryError(
            "not_found",
            "Code 项目或 Task 工作域不存在",
          );
        }
        const root = await insertRoot(scoped, {
          ...input,
          scope: {
            ...input.scope,
            additionalDirectories: project.additional_directories,
          },
        });
        const initial = input.initializeInput?.(root);
        if (initial)
          await writeState(scoped, root, initial.state, initial.activeRunId);
        const snapshot = (initial?.state ?? root.state)?.snapshots.find(
          (entry) => entry.sessionId === root.id,
        );
        if (!snapshot)
          throw new CodeUiRepositoryError(
            "not_found",
            "新 Task 根快照不存在。",
          );
        const ack = protocol.commandAckSchema.parse({
          commandId: input.command.commandId,
          status: "accepted",
          revisionAtDecision: initial ? snapshot.revision : 0,
          result: {
            type: "createSession",
            sessionId: root.id,
            taskControl: {
              projectId: root.project_id,
              branchGeneration: Number(root.branch_generation),
            },
            ...(initial
              ? { input: { delivery: "startNow", inputId: initial.inputId } }
              : {}),
          },
        });
        await scoped.execute(
          `insert into public.code_ui_commands (instance_id, client_id, command_id, session_id, parameter_fingerprint, ack, status)
           values (:instance, $1, $2, $3, $4, $5::jsonb, 'accepted')`,
          [
            input.command.clientId,
            input.command.commandId,
            input.sessionId,
            input.command.fingerprint,
            jsonbSafeStringify(ack),
          ],
        );
        return ack;
      });
    },
    async readRunFailure(instanceId: string, sessionId: string, runId: string) {
      return persistence.forInstance(instanceId).queryOne<{
        error_code: string | null;
        error_message: string;
        completed_at: string | Date | null;
      }>(
        `select r.error_code, r.error_message, r.completed_at
         from public.agent_runs r
         join public.chat_sessions s on s.id = r.session_id
         where s.instance_id = :instance and r.session_id = $1 and r.id = $2
           and r.status = 'failed' and r.error_message is not null`,
        [sessionId, runId],
      );
    },
    async findRunOwner(
      instanceId: string,
      runId: string,
    ): Promise<CodeUiSessionRecord | null> {
      return persistence.forInstance(instanceId).queryOne<CodeUiSessionRecord>(
        `select s.* from public.code_ui_sessions s where s.instance_id=:instance
          and s.parent_session_id is null and s.deleted_at is null
          and (exists(select 1 from jsonb_array_elements(coalesce(s.state->'inputs','[]'::jsonb)) i where i->>'runId'=$1)
            or exists(select 1 from jsonb_array_elements(coalesce(s.state->'runWorkContexts','[]'::jsonb)) r where r->>0=$1))`,
        [runId],
      );
    },
    async find(
      instanceId: string,
      sessionId: string,
    ): Promise<CodeUiSessionRecord | null> {
      return persistence
        .forInstance(instanceId)
        .queryOne<CodeUiSessionRecord>(
          "select * from public.code_ui_sessions where instance_id = :instance and id = $1 and deleted_at is null",
          [sessionId],
        );
    },
    /** 折叠占位取回原文：只读、只认该根 Task 事件表里的终态工具调用。 */
    async readToolCompletion(
      instanceId: string,
      rootSessionId: string,
      runId: string,
      toolCallId: string,
    ): Promise<Extract<StreamEvent, { type: "tool.completed" }> | null> {
      const row = await persistence
        .forInstance(instanceId)
        .queryOne<SqlRow & { payload: unknown }>(
          "select payload from public.code_ui_events where instance_id = :instance and root_session_id = $1 and payload->>'type' = 'tool.completed' and payload->>'runId' = $2 and payload->>'toolCallId' = $3 order by seq desc limit 1",
          [rootSessionId, runId, toolCallId],
        );
      if (!row) return null;
      const parsed = streamEventSchema.safeParse(row.payload);
      if (!parsed.success || parsed.data.type !== "tool.completed")
        throw new CodeUiRepositoryError(
          "command_conflict",
          "工具输出事件不可读，不能取回原文。",
        );
      return parsed.data;
    },
    async list(
      instanceId: string,
      projectId: string,
    ): Promise<CodeUiSessionRecord[]> {
      return persistence.forInstance(instanceId).query<CodeUiSessionRecord>(
        `select * from public.code_ui_sessions
          where instance_id = :instance and project_id = $1 and parent_session_id is null and deleted_at is null
          order by updated_at desc, id`,
        [projectId],
      );
    },
    async listRoots(instanceId: string): Promise<CodeUiSessionRecord[]> {
      return persistence.forInstance(instanceId).query<CodeUiSessionRecord>(
        `select s.* from public.code_ui_sessions s join public.projects p on p.id = s.project_id
         where s.instance_id = :instance and p.instance_id = :instance and p.enabled_modes && array['code','design']::text[] and p.archived_at is null
           and s.parent_session_id is null order by s.updated_at desc, s.id`,
      );
    },
    async listVersion(instanceId: string, projectId: string): Promise<number> {
      // 包含删除墓碑，列表序号不会因删除或归档倒退。
      const record = await persistence
        .forInstance(instanceId)
        .queryOne<SqlRow & { seq: string }>(
          "select coalesce(sum(revision + 1), 0)::text as seq from public.code_ui_sessions where instance_id = :instance and project_id = $1 and parent_session_id is null",
          [projectId],
        );
      return Number(record?.seq ?? 0);
    },
    async applyCommand(
      instanceId: string,
      envelope: protocol.CommandEnvelope,
      fingerprint: string,
      decide: (root: CodeUiSessionRecord) => {
        state: CodeUiConversationState | null;
        activeRunId: string | null;
        ack: protocol.CommandAck;
        settlements?: CodeInputSettlement[];
      },
    ) {
      if (!envelope.sessionId)
        throw new CodeUiRepositoryError("not_found", "Code 命令缺少会话身份");
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        await scoped.query(
          "select pg_advisory_xact_lock(hashtextextended(:instance::text || '/' || $1 || '/' || $2, 0))",
          [envelope.clientId, envelope.commandId],
        );
        const previous = await scoped.queryOne<
          SqlRow & {
            parameter_fingerprint: string | null;
            ack: protocol.CommandAck | null;
            status: string;
          }
        >(
          "select parameter_fingerprint, ack, status from public.code_ui_commands where instance_id = :instance and client_id = $1 and command_id = $2",
          [envelope.clientId, envelope.commandId],
        );
        if (previous) {
          if (previous.status === "deleted")
            throw new CodeUiRepositoryError("not_found", "命令所属会话已删除");
          if (previous.parameter_fingerprint !== fingerprint)
            throw new CodeUiRepositoryError(
              "command_conflict",
              "同一命令键不能提交不同参数",
            );
          if (!previous.ack)
            throw new CodeUiRepositoryError("command_conflict", "命令尚未完成");
          return protocol.commandAckSchema.parse({
            ...previous.ack,
            status: "duplicate",
          });
        }
        const root = await lockRoot(scoped, envelope.sessionId!);
        const rejectedControl = codeUiTaskControlRejection(root, envelope);
        const project = await lockActiveProject(scoped, root);
        if (!project)
          throw new CodeUiRepositoryError(
            "not_found",
            "Code 项目已归档或不存在",
          );
        const requestedContext = (
          envelope.payload as { workContext?: protocol.ConversationWorkContext }
        ).workContext;
        if (
          !rejectedControl &&
          requestedContext &&
          !project.enabled_modes.includes(
            freezeWorkContext(requestedContext).preset,
          )
        )
          throw new CodeUiRepositoryError(
            "command_conflict",
            "项目工作方式已改变，请重新提交。",
          );
        const decision: ReturnType<typeof decide> = rejectedControl
          ? {
              state: null,
              activeRunId: root.active_run_id,
              ack: rejectedControl,
            }
          : decide(root);
        const admitted = decision.state?.inputs?.find(
          (input) =>
            input.intent.sourceCommandId === envelope.commandId &&
            input.intent.clientId === envelope.clientId,
        );
        if (
          admitted &&
          !project.enabled_modes.includes(
            freezeWorkContext(admitted.intent.workContext).preset,
          )
        )
          throw new CodeUiRepositoryError(
            "command_conflict",
            "项目工作方式已改变，输入未接纳。",
          );
        const ack = protocol.commandAckSchema.parse(decision.ack);
        if (decision.state)
          await writeState(
            scoped,
            root,
            decision.state,
            decision.activeRunId,
            envelope.type !== "renameSession",
          );
        for (const settlement of decision.settlements ?? [])
          await scoped.execute(
            `update public.code_ui_commands set ack = $4::jsonb, status = 'failed'
            where instance_id = :instance and session_id = $1 and client_id = $2 and command_id = $3 and status = 'accepted'`,
            [
              root.id,
              settlement.clientId,
              settlement.commandId,
              jsonbSafeStringify(
                protocol.commandAckSchema.parse(settlement.ack),
              ),
            ],
          );
        await scoped.execute(
          `insert into public.code_ui_commands (instance_id, client_id, command_id, session_id, parameter_fingerprint, ack, status)
           values (:instance, $1, $2, $3, $4, $5::jsonb, 'accepted')`,
          [
            envelope.clientId,
            envelope.commandId,
            root.id,
            fingerprint,
            jsonbSafeStringify(ack),
          ],
        );
        return ack;
      });
    },
    /** 命令先持久认领；撤销在已提交的 revoking 状态下等待，不能把停止等待包进 DB 行锁。 */
    async applyScopeCommand(
      instanceId: string,
      envelope: protocol.CommandEnvelope,
      fingerprint: string,
      change: (root: CodeUiSessionRecord) => Promise<void>,
      decide: (root: CodeUiSessionRecord) => {
        state: CodeUiConversationState | null;
        ack: protocol.CommandAck;
        newRoot?: CodeUiRootInsert;
        activeRunId?: string | null;
        threadBinding?: {
          previousThreadId: string;
          threadId: string;
          expectedGeneration: number;
        };
      },
      afterCommit?: (ack: protocol.CommandAck) => Promise<void>,
      failureReasonCode = "scope_update_failed",
    ): Promise<protocol.CommandAck> {
      if (!envelope.sessionId)
        throw new CodeUiRepositoryError("not_found", "授权命令缺少 Task 身份");
      const claimed = await persistence.transaction((tx) =>
        claimScopeCommand(tx.forInstance(instanceId), envelope, fingerprint),
      );
      if (claimed.ack) return claimed.ack;
      let persisted: protocol.CommandAck;
      try {
        await change(claimed.root!);
        persisted = await persistence.transaction(async (tx) => {
          const scoped = tx.forInstance(instanceId);
          await scoped.query(
            "SELECT pg_advisory_xact_lock_shared(hashtextextended('harness-instance:' || :instance::text,0))",
          );
          const root = await lockRoot(scoped, envelope.sessionId!);
          const decision = decide(root);
          const ack = protocol.commandAckSchema.parse(decision.ack);
          if (decision.newRoot) {
            const next = decision.newRoot;
            if (
              ack.status !== "accepted" ||
              ack.result?.type !== "forkAssistant" ||
              ack.result.sessionId !== next.sessionId ||
              root.archived ||
              root.execution_state !== "ready" ||
              next.scope.instanceId !== instanceId ||
              next.projectId !== root.project_id ||
              next.scope.projectId !== root.project_id ||
              next.scope.taskId !== next.sessionId ||
              next.scope.rootDirectory !== root.root_directory ||
              next.scope.sandboxMode !== root.sandbox_mode ||
              JSON.stringify(next.scope.additionalDirectories) !==
                JSON.stringify(root.additional_directories ?? []) ||
              !(await lockActiveProject(scoped, root))
            )
              throw new CodeUiRepositoryError(
                "revision_conflict",
                "分叉Task的目录或授权已改变，未发布新Task。",
              );
            await insertRoot(scoped, next);
            await next.publishArtifacts?.(scoped);
            await publishHistoryPreparation(scoped, {
              clientId: envelope.clientId,
              commandId: envelope.commandId,
              targetTaskId: next.sessionId,
              targetThreadId: next.threadId,
            });
          }
          if (decision.threadBinding) {
            const binding = decision.threadBinding;
            if (
              root.execution_state !== "revoking" ||
              Number(root.scope_generation) !== binding.expectedGeneration ||
              !root.chat_session_id
            )
              throw new CodeUiRepositoryError(
                "revision_conflict",
                "上下文分支发布代际不匹配",
              );
            if (!(await lockActiveProject(scoped, root)))
              throw new CodeUiRepositoryError(
                "not_found",
                "上下文分支的Project已归档",
              );
            const bound = await scoped.execute(
              "update public.chat_sessions set thread_id=$2 where instance_id=:instance and id=$1 and project_id=$3 and mode='code' and thread_id=$4",
              [
                root.chat_session_id,
                binding.threadId,
                root.project_id,
                binding.previousThreadId,
              ],
            );
            if (bound !== 1)
              throw new CodeUiRepositoryError(
                "revision_conflict",
                "原Task的上下文绑定已经改变",
              );
            await scoped.execute(
              "UPDATE langgraph.thread_owners SET root_task_id=$1,updated_at=now() WHERE instance_id=:instance AND thread_id=$2 AND root_task_id IS NULL AND status='active'",
              [root.id, binding.threadId],
            );
            // native上下文与旧资源关闭已完成；ready与新thread/state/ACK必须同事务，
            // 否则进程在发布后退出会留下无法重放收尾的revoking Task。
            const ready = await scoped.execute(
              "update public.code_ui_sessions set execution_state='ready' where instance_id=:instance and root_session_id=$1 and scope_generation=$2 and execution_state='revoking' and deleted_at is null",
              [root.id, binding.expectedGeneration],
            );
            if (ready < 1)
              throw new CodeUiRepositoryError(
                "revision_conflict",
                "上下文分支就绪代际不匹配",
              );
            root.execution_state = "ready";
          }
          if (decision.state)
            await writeState(
              scoped,
              root,
              decision.state,
              decision.activeRunId === undefined
                ? root.active_run_id
                : decision.activeRunId,
            );
          const written = await writeScopeCommandAck(scoped, envelope, ack);
          if (written !== 1)
            throw new CodeUiRepositoryError(
              "not_found",
              "授权命令在完成前已删除",
            );
          return ack;
        });
      } catch (error) {
        let committed: protocol.CommandAck | null;
        try {
          committed = await readPreparedCommandAck(
            persistence,
            instanceId,
            envelope,
            fingerprint,
          );
        } catch {
          throw new CodeUiCommandOutcomeUnknownError();
        }
        if (committed) persisted = committed;
        else {
          const ack = protocol.commandAckSchema.parse({
            commandId: envelope.commandId,
            status: "failed",
            reasonCode: failureReasonCode,
            message:
              error instanceof Error ? error.message : "Task 授权变更失败",
            revisionAtDecision: Number(claimed.root!.revision),
          });
          await persistence.forInstance(instanceId).execute(
            `update public.code_ui_commands set ack = $3::jsonb, status = 'failed'
            where instance_id = :instance and client_id = $1 and command_id = $2 and status = 'pending'`,
            [envelope.clientId, envelope.commandId, jsonbSafeStringify(ack)],
          );
          return ack;
        }
      }
      // 已落库的效果回执不能因readiness/通知失败被改报成未执行；重放也不再次执行effect。
      await afterCommit?.(persisted);
      return persisted;
    },
    async startRunIfCurrent(
      instanceId: string,
      rootSessionId: string,
      runId: string,
      expected: {
        scopeGeneration: number;
        branchGeneration: number;
        inputRequired: boolean;
      },
      start: (root: CodeUiSessionRecord) => void,
    ): Promise<boolean> {
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        const root = await lockRoot(scoped, rootSessionId);
        const input = root.state?.inputs?.find(
          (entry) => entry.runId === runId,
        );
        if (
          root.archived ||
          root.execution_state !== "ready" ||
          Number(root.scope_generation) !== expected.scopeGeneration ||
          Number(root.branch_generation) !== expected.branchGeneration ||
          root.active_run_id !== runId ||
          root.state?.runId !== runId ||
          root.state.closedRuns.includes(runId) ||
          (expected.inputRequired && !input) ||
          (input &&
            (input.status !== "active" ||
              input.scopeGeneration !== expected.scopeGeneration ||
              input.branchGeneration !== expected.branchGeneration))
        )
          return false;
        const project = await lockActiveProject(scoped, root);
        if (
          !project ||
          !project.enabled_modes.includes(
            workContextForRun(root.state!, runId).preset,
          )
        )
          return false;
        // 只登记同步运行句柄，不执行模型 I/O；与 Stop 的同一根锁消除检查/启动窗口。
        start(root);
        return true;
      });
    },
    async appendEvent(
      instanceId: string,
      rootSessionId: string,
      input: { key: string; fingerprint: string; event: unknown },
      apply: (root: CodeUiSessionRecord) => {
        state: CodeUiConversationState;
        activeRunId: string | null;
        unstartedFailure?: Extract<StreamEvent, { type: "run.failed" }>;
        childChat?: {
          sessionId: string;
          threadId: string;
          createdByClientId: string | null;
          title: string;
        };
        settlements?: CodeInputSettlement[];
      },
    ) {
      return persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        const root = await lockRoot(scoped, rootSessionId);
        const previous = await scoped.queryOne<
          SqlRow & { parameter_fingerprint: string }
        >(
          "select parameter_fingerprint from public.code_ui_events where instance_id = :instance and root_session_id = $1 and event_key = $2",
          [root.id, input.key],
        );
        if (previous) {
          if (previous.parameter_fingerprint !== input.fingerprint)
            throw new CodeUiRepositoryError(
              "command_conflict",
              "同一运行事件身份出现不同参数",
            );
          return false;
        }
        const decision = apply(root);
        await writeState(scoped, root, decision.state, decision.activeRunId);
        const failure = decision.unstartedFailure;
        if (
          failure &&
          root.chat_session_id &&
          root.active_run_id === failure.runId &&
          codeUiRunOutcome(root.state, failure.runId) === "active" &&
          !codeUiRunHasStopIntent(root.state, failure.runId)
        )
          await scoped.execute(
            `update public.agent_runs r
                set status = 'failed', error_code = 'run_not_started',
                    error_message = $3, completed_at = $4
              where r.id = $1 and r.session_id = $2 and r.status = 'accepted'
                and exists (select 1 from public.chat_sessions s
                             where s.id = r.session_id and s.instance_id = :instance)`,
            [
              failure.runId,
              root.chat_session_id,
              failure.error.message,
              failure.timestamp,
            ],
          );
        for (const settlement of decision.settlements ?? [])
          await scoped.execute(
            `update public.code_ui_commands set ack = $4::jsonb, status = 'failed'
            where instance_id = :instance and session_id = $1 and client_id = $2 and command_id = $3 and status = 'accepted'`,
            [
              root.id,
              settlement.clientId,
              settlement.commandId,
              jsonbSafeStringify(
                protocol.commandAckSchema.parse(settlement.ack),
              ),
            ],
          );
        if (decision.childChat) {
          const child = decision.childChat;
          await scoped.execute(
            `insert into public.chat_sessions (id, instance_id, project_id, mode, created_by_client_id, thread_id, title)
            values ($1, :instance, $2, 'code', $3, $4, $5) on conflict (id) do nothing`,
            [
              child.sessionId,
              root.project_id,
              child.createdByClientId,
              child.threadId,
              child.title,
            ],
          );
          await scoped.execute(
            `update public.code_ui_sessions set chat_session_id = $1 where instance_id = :instance and id = $1 and root_session_id = $2`,
            [child.sessionId, root.id],
          );
        }
        await scoped.execute(
          `insert into public.code_ui_events (instance_id, root_session_id, seq, event_key, parameter_fingerprint, payload)
           select :instance, $1::uuid, coalesce(max(seq), 0) + 1, $2, $3, $4::jsonb from public.code_ui_events where instance_id = :instance and root_session_id = $1::uuid`,
          [
            root.id,
            input.key,
            input.fingerprint,
            jsonbSafeStringify(input.event),
          ],
        );
        return true;
      });
    },
    /** 批准事实与正文指纹在原Task事务中提交；不是模型转录或Todo。 */
    async readApprovedPlanProof(
      instanceId: string,
      taskId: string,
      runId: string,
      toolCallId: string,
    ) {
      const row = await persistence.forInstance(instanceId).queryOne<
        SqlRow & {
          parameter_fingerprint: string;
          payload: unknown;
        }
      >(
        "select parameter_fingerprint,payload from public.code_ui_events where instance_id=:instance and root_session_id=$1 and event_key=$2",
        [taskId, `plan-exit:${runId}/${toolCallId}`],
      );
      return row
        ? { fingerprint: row.parameter_fingerprint, event: row.payload }
        : null;
    },
    /** 可信文件恢复消费者读原生提交；原文留在私有journal，不经UI展示字段重建。 */
    async readToolCompletions(
      instanceId: string,
      rootSessionId: string,
      runId: string,
      limits: { maxEvents: number; maxBytes: number },
    ): Promise<Array<Extract<StreamEvent, { type: "tool.completed" }>>> {
      const scoped = persistence.forInstance(instanceId);
      const root = await scoped.queryOne<SqlRow & { id: string }>(
        "select id from public.code_ui_sessions where instance_id = :instance and id = $1 and parent_session_id is null and deleted_at is null and state is not null",
        [rootSessionId],
      );
      if (!root)
        throw new CodeUiRepositoryError(
          "not_found",
          "文件提交所属Task已删除或不存在。",
        );
      const predicate =
        "instance_id = :instance and root_session_id = $1 and payload->>'type' = 'tool.completed' and payload->>'runId' = $2 and payload->>'toolName' in ('Write', 'Edit', 'ApplyPatch')";
      const totals = await scoped.queryOne<
        SqlRow & { count: string; bytes: string | null }
      >(
        `select count(*)::text as count, sum(octet_length(payload::text))::text as bytes from public.code_ui_events where ${predicate}`,
        [root.id, runId],
      );
      const rejectBudget = () => {
        throw new CodeUiRepositoryError(
          "command_conflict",
          "文件提交日志超过工作区恢复预算，请调整配置后重试。",
        );
      };
      if (
        Number(totals?.count ?? 0) > limits.maxEvents ||
        Number(totals?.bytes ?? 0) > limits.maxBytes
      )
        rejectBudget();
      const rows = await scoped.query<SqlRow & { payload: unknown }>(
        `select payload from public.code_ui_events where ${predicate} order by seq limit $3`,
        // 多读一条只用于识别并发追加导致的预算越界，不是额外运行额度。
        [root.id, runId, limits.maxEvents + 1],
      );
      if (
        rows.length > limits.maxEvents ||
        Buffer.byteLength(JSON.stringify(rows)) > limits.maxBytes
      )
        rejectBudget();
      return rows.map((row) => {
        const parsed = streamEventSchema.safeParse(row.payload);
        if (!parsed.success || parsed.data.type !== "tool.completed")
          throw new CodeUiRepositoryError(
            "command_conflict",
            "持久文件提交日志不可读，不能安全恢复。",
          );
        return parsed.data;
      });
    },
    async queryCommands(
      instanceId: string,
      clientId: string,
      keys: protocol.CommandKey[],
    ): Promise<protocol.CommandsQueryResult> {
      const results = await Promise.all(
        keys.map(async (key) => {
          const row = await persistence
            .forInstance(instanceId)
            .queryOne<SqlRow & { ack: protocol.CommandAck | null }>(
              "select ack from public.code_ui_commands where instance_id = :instance and client_id = $1 and command_id = $2 and ($3::uuid is null or session_id = $3::uuid)",
              [clientId, key.commandId, key.sessionId],
            );
          return { key, result: row?.ack ?? ("unknown" as const) };
        }),
      );
      return protocol.commandsQueryResultSchema.parse({ results });
    },
    async save(
      instanceId: string,
      rootSessionId: string,
      expectedRevision: number,
      state: CodeUiConversationState,
      activeRunId: string | null,
    ) {
      await persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        const root = await scoped.queryOne<CodeUiSessionRecord>(
          "select * from public.code_ui_sessions where instance_id = :instance and id = $1 and deleted_at is null for update",
          [rootSessionId],
        );
        if (!root)
          throw new CodeUiRepositoryError(
            "not_found",
            "Code 会话已删除或不存在",
          );
        if (Number(root.revision) !== expectedRevision)
          throw new CodeUiRepositoryError(
            "revision_conflict",
            "Code 会话已被其它命令更新",
          );
        await writeState(scoped, root, state, activeRunId);
      });
    },
    async setListState(
      instanceId: string,
      sessionId: string,
      state: { pinned?: boolean; archived?: boolean },
    ) {
      await persistence.forInstance(instanceId).execute(
        `update public.code_ui_sessions set pinned = coalesce($2, pinned), archived = coalesce($3, archived), revision = revision + 1, updated_at = now()
          where instance_id = :instance and id = $1 and deleted_at is null`,
        [sessionId, state.pinned ?? null, state.archived ?? null],
      );
    },
    async delete(instanceId: string, rootSessionId: string) {
      await persistence.transaction(async (tx) => {
        const scoped = tx.forInstance(instanceId);
        await scoped.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('harness-instance:' || :instance::text,0))",
        );
        await scoped.execute(
          `update public.code_ui_sessions set deleted_at = now(), state = null, agent_ref = null, group_admin_agent_ref = null, group_members = '[]'::jsonb, parent_tool_call_id = null, active_run_id = null, root_directory = null, additional_directories = null, unread_at = null, last_unread_at = 0, pin_revision = 0, pinned=false, archived=false, scope_generation = scope_generation + 1, branch_generation=branch_generation+1, execution_state = 'failed', revision = revision + 1
            where instance_id = :instance and root_session_id = $1 and deleted_at is null`,
          [rootSessionId],
        );
        // 根任务树被删除时同步清理团队任务板与消息板：会话是软删除（deleted_at），
        // 外键级联不会触发，必须在本事务内显式删除，避免留下跨树的孤立协作记录。
        await scoped.execute(
          "delete from public.agent_team_tasks where instance_id = :instance and root_task_id = $1",
          [rootSessionId],
        );
        await scoped.execute(
          "delete from public.agent_team_messages where instance_id = :instance and root_task_id = $1",
          [rootSessionId],
        );
        await scoped.execute(
          "delete from public.code_ui_events where instance_id = :instance and root_session_id = $1",
          [rootSessionId],
        );
        await scoped.execute(
          "delete from public.code_ui_outputs where instance_id = :instance and root_session_id = $1",
          [rootSessionId],
        );
        await scoped.execute(
          `update public.code_ui_commands set status = 'deleted', parameter_fingerprint = null, ack = null
            where instance_id = :instance and session_id in
            (select id from public.code_ui_sessions where instance_id = :instance and root_session_id = $1)`,
          [rootSessionId],
        );
        await scoped.execute(
          "DELETE FROM public.agent_turn_boundaries WHERE instance_id=:instance AND task_id IN (SELECT id FROM public.code_ui_sessions WHERE instance_id=:instance AND root_session_id=$1)",
          [rootSessionId],
        );
        await scoped.execute(
          "DELETE FROM public.chat_messages WHERE session_id IN (SELECT chat_session_id FROM public.code_ui_sessions WHERE instance_id=:instance AND root_session_id=$1)",
          [rootSessionId],
        );
        await scoped.execute(
          "UPDATE public.chat_sessions SET title='',thread_id=NULL WHERE instance_id=:instance AND id IN (SELECT chat_session_id FROM public.code_ui_sessions WHERE instance_id=:instance AND root_session_id=$1)",
          [rootSessionId],
        );
      });
    },
  };
}

export type CodeUiRepository = ReturnType<typeof createCodeUiRepository>;
