import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import {
  type CodeExecutionScope,
  type CodeGoalControl,
  type CodeUiWorkspace,
  codeGoalControlSchema,
  codeUiCommandCompanionSchema,
  codeUiControllerTaskListQuerySchema,
  type ExecutionMode,
  zcodeUiProtocol as protocol,
} from "@kenfutwork/shared";
import {
  appSettingsSchema,
  resolveExecutionState,
  zcodeSessionSubagentsParamsSchema,
  zcodeWorkspacePresentationSchema,
} from "@zcode/shared";
import { z } from "zod";
import type { ModelInvocationSnapshot } from "../../providers/types.js";
import { codeUiTerminalRpc } from "../code-terminal/ui-rpc.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { resolveReadOnlyProjectPath } from "../execution/scope-service.js";
import type { GoalService } from "../goals/service.js";
import type { LocalActor } from "../local-instance/types.js";
import type { CodeUiProviderSettingsRpc } from "../model-providers/provider-settings-rpc.js";
import type { PermissionService } from "../permissions/permission-service.js";
import type { TrustedCodeInput } from "./attachments/input-types.js";
import { codeAttachmentsRpc, isCodeAttachmentRpc } from "./attachments/rpc.js";
import {
  CodeAttachmentError,
  type CodeAttachmentsService,
} from "./attachments/types.js";
import type { createCodeUiBackgroundOutputView } from "./background-output-view.js";
import type { CodeUiConnections } from "./connections.js";
import { createCodeUiWindowController } from "./controller-host.js";
import {
  type CodeUiConversationState,
  createCodeUiConversation,
} from "./conversation.js";
import {
  collectTurnFileChanges,
  requireFileChangesTarget,
} from "./file-changes.js";
import type { createCodeUiFileHistory } from "./file-history.js";
import { CodeUiFileIndex, codeUiViewerRpc } from "./files.js";
import { claimGoalContinuation } from "./goal-admission.js";
import { pauseTaskGoal, syncGoal } from "./goals.js";
import type { createCodeUiHistoryEdit } from "./history-edit.js";
import type { createCodeUiHistoryFork } from "./history-fork.js";
import type { createCodeUiFileWatchers } from "./host-file-watcher.js";
import type { CodeUiHostGitRpc } from "./host-git-rpc.js";
import { advanceInputScopes, type CodeAdmittedInput } from "./input-intents.js";
import { taskWorkContextForRoot } from "./output-history.js";
import {
  createCodeUiOwnedHistory,
  requireHistoryFileChanges,
  requireStoredFileChanges,
} from "./owned-history.js";
import type { createCodeUiPluginsHost } from "./plugins.js";
import type {
  CodeInputSettlement,
  PreparedQueueEdit,
} from "./queue-control.js";
import {
  applyCodeQueueCommand,
  CODE_QUEUE_COMMANDS,
  codeInputRouting,
  pauseInterruptedQueue,
} from "./queue-control.js";
import {
  CodeUiRepositoryError,
  type CodeUiSessionRecord,
} from "./repository.js";
import type {
  CodePreparedModel,
  CodeTaskModel,
  CodeUiLoadedConversation,
  CodeUiServiceDeps,
} from "./service.js";
import { listCodeSessionSubagents } from "./subagent-directory.js";
import { codeUiTaskMeta, isTaskClosing } from "./task-index.js";
import type {
  CodeUserInputService,
  UserInputResolutionResult,
} from "./user-input-types.js";
import { freezeWorkContext } from "./work-context.js";
import type {
  CodeUiWorkspaceConfigRequest,
  CodeUiWorkspaceConfigTarget,
  createCodeUiWorkspaceConfigHost,
} from "./workspace-config.js";
import type { HumanWorkspaceRpc } from "./workspace-rpc.js";

const conversationCommandArgsSchema = z.tuple([
  z
    .object({
      workspacePath: z.string().min(1),
      workspaceIdentity: z.string().min(1).optional(),
      projectId: z.uuid().optional(),
      envelope: protocol.commandEnvelopeSchema.strict(),
      goalControl: codeGoalControlSchema.optional(),
      /** 第一方附加字段：本次发送要冻结的执行方式。 */
      ...codeUiCommandCompanionSchema.shape,
    })
    .strict(),
]);

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}

export function codeUiCommandFingerprint(
  envelope: protocol.CommandEnvelope,
  goalControl?: CodeGoalControl,
  executionMode?: ExecutionMode,
): string {
  return createHash("sha256")
    .update(
      canonical({
        sessionId: envelope.sessionId,
        type: envelope.type,
        payload: envelope.payload,
        ...(envelope.taskControl ? { taskControl: envelope.taskControl } : {}),
        ...(goalControl ? { goalControl } : {}),
        ...(executionMode ? { executionMode } : {}),
      }),
    )
    .digest("hex");
}

function requireReadableSessionId(value: unknown, action: string): string {
  const sessionId =
    value && typeof value === "object" && "sessionId" in value
      ? (value as { sessionId?: unknown }).sessionId
      : undefined;
  if (typeof sessionId !== "string" || sessionId.length === 0)
    throw new CodeUiRepositoryError("not_found", `${action}缺少会话身份。`);
  return sessionId;
}

export function publishOnce(
  operation: () => Promise<void>,
): () => Promise<void> {
  let publication: Promise<void> | undefined;
  return () => (publication ??= operation());
}

/** 子会话可在父运行结束后继续提问。运行身份只取自同一 Task 的持久状态。 */
function activeInteractionRuns(root: CodeUiSessionRecord) {
  const runs = new Map<string, string>();
  if (root.active_run_id) runs.set("main", root.active_run_id);
  for (const snapshot of root.state?.snapshots ?? []) {
    if (snapshot.sessionId === root.id || snapshot.control.phase !== "running")
      continue;
    const runId = snapshot.control.activeWorks.find(
      (work) => work.kind === "primaryTurn",
    )?.foregroundExecutionId;
    if (runId) runs.set(snapshot.sessionId, runId);
  }
  return runs;
}

type RpcDispatchResult = {
  result: unknown;
  publish?: () => Promise<void>;
  afterSend?: () => void | Promise<void>;
};

export interface CodeUiHostRpcContext {
  deps: CodeUiServiceDeps;
  goals: GoalService;
  connections: CodeUiConnections;
  controllers: Map<
    string,
    {
      instanceId: string;
      host: ReturnType<typeof createCodeUiWindowController>;
    }
  >;
  humanWorkspace: HumanWorkspaceRpc;
  backgroundOutput: ReturnType<typeof createCodeUiBackgroundOutputView>;
  providerSettings: CodeUiProviderSettingsRpc;
  plugins: ReturnType<typeof createCodeUiPluginsHost> | undefined;
  watchers: ReturnType<typeof createCodeUiFileWatchers>;
  git: CodeUiHostGitRpc | undefined;
  fileIndexes: WeakMap<object, CodeUiFileIndex>;
  fileHistory: ReturnType<typeof createCodeUiFileHistory>;
  historyEdit: ReturnType<typeof createCodeUiHistoryEdit>;
  historyFork: ReturnType<typeof createCodeUiHistoryFork>;
  workspaceConfig: ReturnType<typeof createCodeUiWorkspaceConfigHost>;
  userInputs: CodeUserInputService | undefined;
  inputOwner: { hostId: string; runtimeId: string };
  stoppingCommands: Map<string, Promise<unknown>>;
  isClosing: () => boolean;
  getAttachments: () => CodeAttachmentsService | undefined;
  markAttachmentsUsed: () => void;
  assertConnectionHostOpen: () => void;
  sandboxModeFor: (
    mode: string,
    fallback: CodeExecutionScope["sandboxMode"],
  ) => CodeExecutionScope["sandboxMode"];
  listWorkspaces: (user: LocalActor) => Promise<CodeUiWorkspace[]>;
  requireWorkspace: (
    user: LocalActor,
    workspacePathOrProjectId: string,
  ) => Promise<CodeUiWorkspace>;
  resolveConfigTarget: (
    user: LocalActor,
    request: CodeUiWorkspaceConfigRequest,
  ) => Promise<CodeUiWorkspaceConfigTarget>;
  readWorkspaceConfiguration: (
    user: LocalActor,
    target: CodeUiWorkspaceConfigTarget,
  ) => Promise<{
    mode: string;
    slashCommands: unknown[];
  }>;
  loadConversation: (
    user: LocalActor,
    sessionId: string,
  ) => Promise<CodeUiLoadedConversation>;
  deleteTask: (user: LocalActor, taskId: string) => Promise<void>;
  getSnapshot: (
    user: LocalActor,
    sessionId: string,
  ) => Promise<protocol.ConversationSnapshot>;
  sessionsIndex: (
    user: LocalActor,
    workspacePath: string,
    projectId: string,
    workspaceIdentity?: string,
  ) => Promise<protocol.SessionsIndexSnapshot>;
  refreshTaskProjection: (
    instanceId: string,
    workspacePath: string,
    projectId: string,
  ) => Promise<void>;
  refreshTaskLists: (
    instanceId: string,
    workspacePath: string,
    projectId: string,
  ) => Promise<void>;
  notifyTask: (
    user: LocalActor,
    project: CodeUiWorkspace,
    taskId: string,
    type: "task_created" | "task_status_changed",
  ) => Promise<void>;
  prepareSessionCreation: (
    user: LocalActor,
    envelope: protocol.CommandEnvelope,
  ) => Promise<{ result: protocol.CommandAck; publish?: () => Promise<void> }>;
  sendText: (
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
    goalControl?: CodeGoalControl,
    requestedMode?: ExecutionMode,
  ) => Promise<{ result: protocol.CommandAck; publish?: () => Promise<void> }>;
  verifiedInputReplay: (
    instanceId: string,
    envelope: protocol.CommandEnvelope,
    goalControl?: CodeGoalControl,
    requestedMode?: ExecutionMode,
  ) => Promise<protocol.CommandAck | null>;
  prepareModelInvocation: (
    user: LocalActor,
    selection: NonNullable<protocol.SessionConfigState["modelSelection"]>,
  ) => Promise<ModelInvocationSnapshot>;
  prepareGoalModel: (
    user: LocalActor,
    state: CodeUiConversationState,
  ) => Promise<CodePreparedModel & { harnessId: string }>;
  prepareInputModel: (
    user: LocalActor,
    selection: protocol.SessionConfigState["modelSelection"],
  ) => Promise<CodePreparedModel>;
  requireGoalFence: (
    goal: CodeUiConversationState["goalRecord"],
    control: CodeGoalControl | undefined,
  ) => void;
  pauseGoalForModel: (
    user: LocalActor,
    root: CodeUiSessionRecord,
    goal: NonNullable<CodeUiConversationState["goalRecord"]>,
    error: unknown,
  ) => Promise<void>;
  preemptInput: (
    user: LocalActor,
    taskId: string,
    dispatch: CodeAdmittedInput,
  ) => Promise<boolean>;
  dispatchQueuedInput: (
    user: LocalActor,
    project: CodeUiWorkspace,
    taskId: string,
    dispatch: CodeAdmittedInput,
  ) => Promise<{ completion: Promise<void> } | null>;
  drainQueuedInput: (user: LocalActor, taskId: string) => Promise<void>;
  runTurn: (
    user: LocalActor,
    project: CodeUiWorkspace,
    sessionId: string,
    threadId: string,
    runId: string,
    text: string,
    prepared: CodeTaskModel,
    codeInputs?: TrustedCodeInput[],
    backgroundInputIdentity?: { clientId: string; sourceCommandId: string },
  ) => Promise<void>;
}

/** 宿主 RPC 与 V4 传输命令分派器：集中承载 hostRpc / transportRpc 及各类会话控制命令。 */
export function createCodeUiHostRpcDispatcher(ctx: CodeUiHostRpcContext) {
  async function taskIndexRpc(
    user: LocalActor,
    method: string,
    args: unknown[],
  ) {
    const supported = new Set([
      "listTasks",
      "listPinnedTasks",
      "listArchivedTasks",
      "listPinnedTaskIds",
      "listDeletedTaskIds",
      "getTaskMeta",
      "deleteTask",
      "getTaskSessionFilePath",
      "getTaskNativeSessionLogFile",
    ]);
    if (!supported.has(method)) return null;
    if (method === "getTaskNativeSessionLogFile") {
      // 原 ZCode Agent 把结构化日志写入 ~/.zcode 下；本内核无该原生日志文件，
      // 按接口定义返回空路径（provider/path 均可空），避免 UI 轮询收到 501。
      return { result: { provider: null, path: null, exists: false } };
    }
    if (method === "getTaskSessionFilePath") {
      const request = args[0] as
        | { workspacePath?: string; taskId?: string }
        | undefined;
      if (!request?.workspacePath || !request?.taskId)
        throw new CodeUiRepositoryError(
          "not_found",
          "读取 task 快照路径缺少工作区或 Task 身份。",
        );
      return {
        result: {
          path: `${request.workspacePath}/${request.taskId}.zcode-session`,
          exists: false,
        },
      };
    }
    const workspace = await ctx.deps.localInstance.resolve(user);
    const target = args[0] as {
      workspacePath: string;
      taskId?: string;
      projectId?: string;
      workspaceIdentity?: string;
    };
    if (method === "deleteTask") {
      if (!target?.taskId)
        throw new CodeUiRepositoryError("not_found", "删除缺少根Task身份。");
      const loaded = await ctx.loadConversation(user, target.taskId);
      if (
        loaded.entry.parent_session_id ||
        loaded.project.path !== target.workspacePath ||
        (target.projectId && target.projectId !== loaded.project.projectId) ||
        (target.workspaceIdentity &&
          target.workspaceIdentity !==
            JSON.stringify([loaded.project.projectId, loaded.project.path]))
      )
        throw new CodeUiRepositoryError(
          "not_found",
          "删除目标不属于该Project与根Task固定目录。",
        );
      await ctx.deleteTask(user, loaded.root.id);
      return { result: null };
    }
    if (method === "getTaskMeta") {
      const projects = await ctx.listWorkspaces(user);
      const found = target?.taskId
        ? await ctx.deps.repository.find(workspace.instanceId, target.taskId)
        : null;
      const record =
        found &&
        !found.deleted_at &&
        !found.parent_session_id &&
        found.id === found.root_session_id
          ? found
          : null;
      const project =
        record &&
        projects.find((entry) => entry.projectId === record.project_id);
      if (target?.projectId && project?.projectId !== target.projectId)
        throw new CodeUiRepositoryError(
          "not_found",
          "Task 不属于指定 Code 项目。",
        );
      return {
        result:
          record?.root_directory && project
            ? codeUiTaskMeta(record, record.root_directory)
            : null,
      };
    }
    if (method === "listPinnedTaskIds") {
      const projects = await ctx.listWorkspaces(user);
      const records = await ctx.deps.repository.listRoots(workspace.instanceId);
      return {
        result: records
          .filter(
            (entry) =>
              entry.pinned &&
              !entry.archived &&
              entry.root_directory &&
              projects.some(
                (project) => project.projectId === entry.project_id,
              ) &&
              codeUiTaskMeta(entry, entry.root_directory),
          )
          .map((entry) => entry.id),
      };
    }
    const project = await ctx.requireWorkspace(
      user,
      target.projectId ?? target.workspacePath,
    );
    if (method === "listDeletedTaskIds") {
      const records = await ctx.deps.repository.listRoots(workspace.instanceId);
      return {
        result: records
          .filter(
            (entry) =>
              entry.project_id === project.projectId && entry.deleted_at,
          )
          .map((entry) => entry.id),
      };
    }
    const scoped = await ctx.deps.repository.list(
      workspace.instanceId,
      project.projectId,
    );
    const visible = scoped.filter((entry) =>
      method === "listArchivedTasks"
        ? entry.archived
        : method === "listPinnedTasks"
          ? entry.pinned && !entry.archived
          : !entry.archived && !entry.pinned,
    );
    return {
      result: visible.flatMap((entry) => {
        const meta = entry.root_directory
          ? codeUiTaskMeta(entry, entry.root_directory)
          : null;
        return meta ? [meta] : [];
      }),
    };
  }

  async function hostRpc(
    user: LocalActor,
    service: string,
    method: string,
    args: unknown[],
    connectionId?: string,
    requestSignal?: AbortSignal,
  ): Promise<RpcDispatchResult | null> {
    ctx.assertConnectionHostOpen();
    const contributed = ctx.deps.hostRpcHandler?.(service, method);
    // 空字符串是客户端「尚未绑定连接」的载具口径，与未传等价；
    // 否则重连窗口的 connection-less 读取会被所有权守卫误报成连接丢失。
    const bound = connectionId ? connectionId : undefined;
    if (bound !== undefined || contributed) {
      const owner = await ctx.deps.localInstance.resolve(user);
      if (contributed) {
        const context = ctx.connections.context(
          owner.instanceId,
          bound,
          user.accessClientId,
        );
        return {
          result: await contributed.call(context.actor, args, {
            ...context,
            requestSignal,
          }),
        };
      }
      ctx.connections.require(
        owner.instanceId,
        bound,
        false,
        user.accessClientId,
      );
    }
    if (service === "zcode-session" && method === "setGoalBudget") {
      const value = args[0];
      if (!value || typeof value !== "object" || Array.isArray(value))
        throw new Error("目标预算参数无效");
      const input = value as Record<string, unknown>;
      if (
        typeof input.taskId !== "string" ||
        typeof input.commandId !== "string" ||
        typeof input.revision !== "number" ||
        !(input.tokenBudget === null || typeof input.tokenBudget === "number")
      )
        throw new Error("目标预算参数无效");
      const loaded = await ctx.loadConversation(user, input.taskId);
      if (loaded.entry.parent_session_id)
        throw new Error("目标预算只能设置当前根Task");
      const envelope: protocol.CommandEnvelope = {
        clientId: `host.budget:${user.accessClientId ?? "script"}`,
        commandId: input.commandId,
        sessionId: input.taskId,
        taskControl: {
          projectId: loaded.root.project_id,
          branchGeneration: Number(loaded.root.branch_generation),
        },
        type: "sendText",
        payload: { revision: input.revision, tokenBudget: input.tokenBudget },
        issuedAt: Date.now(),
      };
      const ack = await ctx.deps.repository.applyCommand(
        loaded.instanceId,
        envelope,
        codeUiCommandFingerprint(envelope),
        (root) => {
          const state = structuredClone(root.state!);
          if (
            !state.goalRecord ||
            root.archived ||
            root.execution_state !== "ready"
          )
            throw new Error("当前Task没有有效目标");
          state.goalRecord = ctx.goals.setBudget(state.goalRecord, {
            goalId: state.goalRecord.goalId,
            revision: input.revision as number,
            tokenBudget: input.tokenBudget as number | null,
          });
          syncGoal(state, root.id);
          const snapshot = state.snapshots.find(
            (item) => item.sessionId === root.id,
          )!;
          snapshot.seq += 1;
          snapshot.revision += 1;
          return {
            state,
            activeRunId: root.active_run_id,
            ack: {
              commandId: envelope.commandId,
              status: "accepted",
              revisionAtDecision: snapshot.revision,
            },
          };
        },
      );
      const current = await ctx.deps.repository.find(
        loaded.instanceId,
        input.taskId,
      );
      if (
        ack.status === "accepted" &&
        current?.state?.goalRecord?.reason === "budget.stop" &&
        current.active_run_id
      )
        ctx.deps.agentRuns.cancelRun(current.active_run_id);
      return {
        result: ack,
        publish: () =>
          ctx.refreshTaskProjection(
            loaded.instanceId,
            loaded.project.path,
            loaded.project.projectId,
          ),
      };
    }
    if (service === "window-controller") {
      const owner = await ctx.deps.localInstance.resolve(user);
      const connection = ctx.connections.require(
        owner.instanceId,
        bound,
        true,
        user.accessClientId,
      );
      if (ctx.isClosing())
        throw new CodeUiRepositoryError("not_found", "Code通知宿主已关闭。");
      let controller = ctx.controllers.get(connection.hello.connectionId)?.host;
      if (!controller) {
        controller = createCodeUiWindowController({
          actor: user,
          instanceId: owner.instanceId,
          connectionId: connection.hello.connectionId,
          connections: ctx.connections,
          repository: ctx.deps.repository,
          settings: ctx.deps.settings,
          listWorkspaces: () => ctx.listWorkspaces(user),
        });
        ctx.controllers.set(connection.hello.connectionId, {
          instanceId: owner.instanceId,
          host: controller,
        });
      }
      if (method === "listTaskList") {
        const query = codeUiControllerTaskListQuerySchema.parse(args[0]);
        const settings = await ctx.deps.settings.getInstanceSettings(
          user,
          owner.instanceId,
        );
        return controller.call(method, {
          ...query,
          limit: Math.min(
            query.limit ?? settings.codeSearchMaxResults,
            settings.codeSearchMaxResults,
          ),
        });
      }
      return controller.call(method, args[0]);
    }
    if (service === "memory" && ctx.deps.memory) {
      // 记忆只读通道不依赖通知连接；携带绑定时仍校验连接所有权。
      const owner = await ctx.deps.localInstance.resolve(user);
      if (bound !== undefined)
        ctx.connections.require(
          owner.instanceId,
          bound,
          false,
          user.accessClientId,
        );
      return ctx.deps.memory.call(user, method, args);
    }
    if (service === "plugin-management" && ctx.plugins) {
      const owner = await ctx.deps.localInstance.resolve(user);
      ctx.connections.require(
        owner.instanceId,
        bound,
        false,
        user.accessClientId,
      );
      return ctx.plugins.call(user, method, args[0]);
    }
    if (service === "file-watcher" || service === "git") {
      const owner = await ctx.deps.localInstance.resolve(user);
      const current = ctx.connections.require(owner.instanceId, bound, false);
      if (current.hello.auth.userId !== user.instanceId)
        throw new CodeUiRepositoryError(
          "not_found",
          "宿主连接不属于当前用户。",
        );
      const connection = {
        connectionId: bound!,
        instanceId: owner.instanceId,
      };
      return service === "file-watcher"
        ? ctx.watchers.call(user, method, args, connection)
        : (ctx.git?.call(user, method, args, connection) ?? null);
    }
    if (
      service === "providerSettingsService" ||
      service === "modelSelectionService"
    ) {
      // 实例作用域读写不依赖通知连接；仅在携带绑定时校验连接所有权。
      if (bound !== undefined) {
        const owner = await ctx.deps.localInstance.resolve(user);
        ctx.connections.require(owner.instanceId, bound, false);
      }
      return ctx.providerSettings.call(user, service, method, args);
    }
    if (service === "terminal" && ctx.deps.terminals) {
      const owner = await ctx.deps.localInstance.resolve(user);
      ctx.connections.require(owner.instanceId, bound, false);
      const preferences = appSettingsSchema.parse(
        await ctx.deps.repository.readHumanPreferences(owner.instanceId),
      );
      return codeUiTerminalRpc({
        terminals: ctx.deps.terminals,
        actor: user,
        connectionId: bound!,
        method,
        args,
        preferences: {
          terminalInheritSystemProfile:
            preferences.terminalInheritSystemProfile,
          ...(preferences.terminalFontFamily !== undefined
            ? { terminalFontFamily: preferences.terminalFontFamily }
            : {}),
        },
        subscriber: (terminalId) => ({
          output: (data) =>
            ctx.connections.send(owner.instanceId, bound!, {
              event: "service",
              service: "terminal",
              name: "onDynamicData",
              terminalId,
              data,
            }),
          exit: (exit) =>
            ctx.connections.send(owner.instanceId, bound!, {
              event: "service",
              service: "terminal",
              name: "onDynamicExit",
              terminalId,
              data: exit.exitCode ?? -1,
            }),
        }),
      });
    }
    if (
      service === "workspace" ||
      service === "file" ||
      service === "setting"
    ) {
      const owner = await ctx.deps.localInstance.resolve(user);
      const connection = ctx.connections.require(
        owner.instanceId,
        bound,
        false,
      );
      const human = await ctx.humanWorkspace.call(user, service, method, args);
      if (human) return human;
      if (service === "file") {
        const outputFile = await ctx.backgroundOutput.file(
          user,
          method,
          args[0],
        );
        if (outputFile) return outputFile;
        const settings = await ctx.deps.settings.getInstanceSettings(
          user,
          owner.instanceId,
        );
        let fileIndex = ctx.fileIndexes.get(connection);
        if (!fileIndex) {
          fileIndex = new CodeUiFileIndex();
          ctx.fileIndexes.set(connection, fileIndex);
        }
        const opened = new Map<
          string,
          Pick<ExecutionScopeHandle, "resolvePath">
        >();
        const scopes = ctx.deps.executionScopes;
        let search:
          | Awaited<ReturnType<typeof scopes.openTaskFileSearch>>
          | undefined;
        const result = await codeUiViewerRpc({
          method,
          value: args[0],
          limits: settings,
          fileIndex,
          resolvePath: async (viewer, path, operation = "read") => {
            if (viewer.kind === "task") {
              if (method === "searchWorkspaceFiles" && operation === "read") {
                search ??= await scopes.openTaskFileSearch(
                  user,
                  viewer.taskId,
                  path,
                );
                return search.resolvePath(path);
              }
              let scope = opened.get(viewer.taskId);
              if (!scope) {
                scope =
                  operation === "read"
                    ? await scopes.openTaskPreview(user, viewer.taskId)
                    : await scopes.openTask(user, viewer.taskId);
                opened.set(viewer.taskId, scope);
              }
              return scope.resolvePath(path, operation);
            }
            if (operation === "write") {
              throw new CodeUiRepositoryError(
                "command_conflict",
                "请在任务工作域中编辑并保存文件。",
              );
            }
            const project = (await ctx.listWorkspaces(user)).find(
              (entry) => entry.projectId === viewer.projectId,
            );
            if (!project)
              throw new CodeUiRepositoryError(
                "not_found",
                "文件预览的 Code 项目不可见。",
              );
            return resolveReadOnlyProjectPath(
              {
                rootDirectory: project.path,
                additionalDirectories: project.additionalDirectories,
              },
              path,
            );
          },
        });
        await search?.verify();
        return result;
      }
    }
    if (service === "zcode-task") return taskIndexRpc(user, method, args);
    if (service === "system" && method === "info")
      return { result: { homedir: homedir(), platform: process.platform } };
    if (service === "zcode-session" && method === "readWorkspacePresentation") {
      const request = args[0] as CodeUiWorkspaceConfigRequest;
      const target = await ctx.resolveConfigTarget(user, request);
      const presentation = await ctx.readWorkspaceConfiguration(user, target);
      return {
        result: zcodeWorkspacePresentationSchema.parse({
          workspace: {
            workspacePath: target.workspacePath,
            workspaceKey: request.workspaceIdentity ?? target.workspacePath,
          },
          ...presentation,
        }),
      };
    }
    return null;
  }

  async function resumeGoal(user: LocalActor, taskId: string): Promise<void> {
    if (ctx.isClosing()) return;
    const loaded = await ctx.loadConversation(user, taskId);
    const goal = loaded.root.state?.goalRecord;
    if (
      !goal ||
      !["active", "notSatisfied"].includes(goal.status) ||
      goal.claimedRunId
    )
      return;
    const snapshot = loaded.host.getSnapshot();
    if (
      snapshot.config.planEnabled ||
      loaded.root.active_run_id ||
      snapshot.queue.items.length ||
      snapshot.pendingInteractions.length ||
      loaded.root.state?.inputs?.some(
        (input) => input.status === "reserved" || input.status === "queued",
      )
    )
      return;
    let prepared: CodePreparedModel & { harnessId: string };
    try {
      prepared = await ctx.prepareGoalModel(user, loaded.root.state!);
    } catch (error) {
      await ctx.pauseGoalForModel(user, loaded.root, goal, error);
      return;
    }
    const { selection } = prepared;
    const thread = await ctx.deps.threads.resolveOwnedSessionThread(
      user,
      taskId,
    );
    const runId = randomUUID();
    const text = `继续推进当前目标：${goal.objective}。检查实际结果；未通过验收时继续工作，有真实证据后调用 VerifyGoal。`;
    const commandId = `goal:${goal.goalId}:${goal.revision}:${goal.iteration}`;
    const envelope: protocol.CommandEnvelope = {
      clientId: "host.goal",
      commandId,
      sessionId: taskId,
      taskControl: {
        projectId: loaded.root.project_id,
        branchGeneration: Number(loaded.root.branch_generation),
      },
      type: "sendText",
      payload: { text },
      issuedAt: Date.now(),
    };
    const ack = await ctx.deps.repository.applyCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope),
      (root) => {
        return claimGoalContinuation(
          root,
          {
            goalId: goal.goalId,
            revision: goal.revision,
            runId,
            commandId,
            text,
            owner: ctx.inputOwner,
            at: Date.now(),
            modelSelection: selection,
            ...(ctx.deps.captureContributions
              ? {
                  frozenContributions: ctx.deps.captureContributions(
                    freezeWorkContext(root.state?.goalModel?.workContext)
                      .preset,
                  ),
                }
              : {}),
          },
          ctx.goals,
        );
      },
    );
    if (ack.status !== "accepted") return;
    await ctx.refreshTaskProjection(
      loaded.instanceId,
      loaded.project.path,
      loaded.project.projectId,
    );
    void ctx
      .runTurn(
        user,
        loaded.project,
        taskId,
        thread.threadId,
        runId,
        text,
        prepared,
        undefined,
        { clientId: envelope.clientId, sourceCommandId: commandId },
      )
      .catch((error: unknown) =>
        console.warn("[code-ui] Goal运行失败：", error),
      );
  }

  async function prepareGoalCommand(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
    loaded: CodeUiLoadedConversation,
    goalControl?: CodeGoalControl,
  ) {
    const goals = ctx.goals;
    const resumedModel =
      envelope.type === "resumeGoal"
        ? goalControl?.resumeModelSelection
          ? {
              selection: goalControl.resumeModelSelection,
              modelInvocation: await ctx.prepareModelInvocation(
                user,
                goalControl.resumeModelSelection,
              ),
            }
          : await ctx.prepareGoalModel(user, loaded.root.state!)
        : undefined;
    const ack = await ctx.deps.repository.applyCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope, goalControl),
      (root) => {
        const state = structuredClone(root.state!);
        const goal = state.goalRecord;
        if (goalControl) ctx.requireGoalFence(goal, goalControl);
        if (!goal || root.archived || isTaskClosing(root))
          throw new CodeUiRepositoryError(
            "command_conflict",
            "目标已不可用，请刷新会话。",
          );
        if (envelope.type === "resumeGoal" && root.execution_state !== "ready")
          throw new CodeUiRepositoryError(
            "command_conflict",
            "请确认任务权限后再继续目标。",
          );
        state.goalRecord =
          envelope.type === "pauseGoal"
            ? goals.pause(goal, {
                goalId: goal.goalId,
                revision: goal.revision,
                reason: "user.pause",
                at: Date.now(),
              })
            : goals.resume(goal, {
                goalId: goal.goalId,
                revision: goal.revision,
                branchGeneration: Number(root.branch_generation),
              });
        if (resumedModel) {
          state.goalModel = {
            goalId: goal.goalId,
            harnessId: state.goalModel!.harnessId,
            selection: resumedModel.selection,
            invocation: resumedModel.modelInvocation,
            workContext: freezeWorkContext(state.goalModel?.workContext),
          };
        }
        syncGoal(state, root.id);
        const snapshot = state.snapshots.find(
          (item) => item.sessionId === root.id,
        )!;
        snapshot.seq += 1;
        snapshot.revision += 1;
        return {
          state,
          activeRunId: root.active_run_id,
          ack: {
            commandId: envelope.commandId,
            status: "accepted",
            revisionAtDecision: snapshot.revision,
          },
        };
      },
    );
    return {
      result: ack,
      publish: publishOnce(async () => {
        if (
          ack.status === "accepted" &&
          envelope.type === "pauseGoal" &&
          loaded.root.active_run_id
        )
          await ctx.deps.agentRuns.cancelRunAndWait(loaded.root.active_run_id);
        await ctx.refreshTaskProjection(
          loaded.instanceId,
          workspacePath,
          loaded.project.projectId,
        );
        if (ack.status === "accepted" && envelope.type === "resumeGoal")
          await resumeGoal(user, loaded.root.id);
      }),
    };
  }

  async function goalCommand(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
    goalControl?: CodeGoalControl,
  ) {
    if (!envelope.sessionId) throw new Error("目标缺少Task身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (loaded.entry.parent_session_id || loaded.project.path !== workspacePath)
      throw new Error("目标不属于当前Task");
    const replay = await ctx.verifiedInputReplay(
      loaded.instanceId,
      envelope,
      goalControl,
    );
    if (replay) return { result: replay, publish: publishOnce(async () => {}) };
    try {
      return await prepareGoalCommand(
        user,
        workspacePath,
        envelope,
        loaded,
        goalControl,
      );
    } catch (error) {
      const raced = await ctx.verifiedInputReplay(
        loaded.instanceId,
        envelope,
        goalControl,
      );
      if (raced) return { result: raced, publish: publishOnce(async () => {}) };
      throw error;
    }
  }

  async function renameSession(
    actor: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "改名缺少 Task 身份。");
    const loaded = await ctx.loadConversation(actor, envelope.sessionId);
    if (loaded.entry.parent_session_id || loaded.project.path !== workspacePath)
      throw new CodeUiRepositoryError(
        "not_found",
        "改名目标不属于该根 Task 与固定目录。",
      );
    const { title } = protocol.commandPayloadSchemas.renameSession.parse(
      envelope.payload,
    );
    const ack = await ctx.deps.repository.applyCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope),
      (root) => {
        if (isTaskClosing(root))
          throw new CodeUiRepositoryError(
            "command_conflict",
            "任务正在变更，请稍后再改名。",
          );
        const state = structuredClone(root.state!);
        const snapshot = state.snapshots.find(
          (entry) => entry.sessionId === root.id,
        );
        if (!snapshot)
          throw new CodeUiRepositoryError("not_found", "Task 根快照不存在。");
        const changed =
          snapshot.meta.title !== title ||
          snapshot.meta.titleSource !== "custom";
        if (changed) {
          snapshot.meta = { ...snapshot.meta, title, titleSource: "custom" };
          snapshot.seq += 1;
          snapshot.revision += 1;
        }
        return {
          state: changed ? state : null,
          activeRunId: root.active_run_id,
          ack: {
            commandId: envelope.commandId,
            status: changed ? "accepted" : "noop",
            revisionAtDecision: snapshot.revision,
          },
        };
      },
    );
    return {
      result: ack,
      publish: publishOnce(async () => {
        if (ack.status !== "accepted") return;
        await ctx.refreshTaskLists(
          loaded.instanceId,
          loaded.project.path,
          loaded.project.projectId,
        );
      }),
    };
  }

  async function setFollowupMode(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "追问偏好缺少Task身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (loaded.entry.parent_session_id || loaded.project.path !== workspacePath)
      throw new CodeUiRepositoryError(
        "not_found",
        "追问偏好不属于该根Task与固定目录",
      );
    const { mode } = protocol.commandPayloadSchemas.setFollowupMode.parse(
      envelope.payload,
    );
    const ack = await ctx.deps.repository.applyCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope),
      (root) => {
        if (root.archived)
          throw new CodeUiRepositoryError(
            "command_conflict",
            "任务已归档，请恢复后再修改追问设置。",
          );
        const state = structuredClone(root.state!);
        const snapshot = state.snapshots.find(
          (entry) => entry.sessionId === root.id,
        );
        if (!snapshot)
          throw new CodeUiRepositoryError("not_found", "Task根快照不存在");
        if (
          envelope.baseRevision !== snapshot.revision ||
          (envelope.baseLogEpoch !== undefined &&
            envelope.baseLogEpoch !== snapshot.logEpoch)
        )
          return {
            state: null,
            activeRunId: root.active_run_id,
            ack: {
              commandId: envelope.commandId,
              status: "stale",
              reasonCode:
                envelope.baseRevision !== snapshot.revision
                  ? "proto.staleRevision"
                  : "proto.staleLogEpoch",
              message: "会话设置已改变，请刷新后再修改追问设置。",
              revisionAtDecision: snapshot.revision,
            },
          };
        snapshot.config = { ...snapshot.config, followupMode: mode };
        snapshot.inputRouting = codeInputRouting(snapshot);
        snapshot.seq += 1;
        snapshot.revision += 1;
        return {
          state,
          activeRunId: root.active_run_id,
          ack: {
            commandId: envelope.commandId,
            status: "accepted",
            revisionAtDecision: snapshot.revision,
          },
        };
      },
    );
    return {
      result: ack,
      publish: publishOnce(async () => {
        if (ack.status !== "accepted") return;
        await ctx.refreshTaskProjection(
          loaded.instanceId,
          loaded.project.path,
          loaded.project.projectId,
        );
      }),
    };
  }

  async function switchMode(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "权限命令缺少 Task 身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (
      loaded.entry.parent_session_id ||
      loaded.project.path !== workspacePath
    ) {
      throw new CodeUiRepositoryError(
        "command_conflict",
        "只可在所属根 Task 调整执行权限",
      );
    }
    const { mode } =
      protocol.commandPayloadSchemas.switchCollaborationMode.parse(
        envelope.payload,
      );
    let switched:
      | {
          runId: string | null;
          scopeGeneration: number;
          branchGeneration: number;
          previousMode: CodeExecutionScope["sandboxMode"];
          generation: number;
        }
      | undefined;
    let change = ctx.deps.repository.applyScopeCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope),
      async (root) => {
        // 规划别名只收窄应用策略，不撤销或扩大用户已经授权的物理工作域。
        if (mode === "plan") return;
        const scope = await ctx.deps.executionScopes.updateTask(
          user,
          loaded.root.id,
          {
            sandboxMode: ctx.sandboxModeFor(mode, "workspace-write"),
            interactionOwners: {
              branchGeneration: Number(root.branch_generation),
              activeRuns: activeInteractionRuns(root),
            },
          },
        );
        switched = {
          runId: root.active_run_id,
          scopeGeneration: Number(root.scope_generation),
          branchGeneration: Number(root.branch_generation),
          previousMode: root.sandbox_mode,
          generation: scope.generation,
        };
      },
      (root) => {
        const state = structuredClone(root.state!);
        const snapshot = state.snapshots.find(
          (item) => item.sessionId === root.id,
        );
        if (!snapshot)
          throw new CodeUiRepositoryError("not_found", "Task 根快照不存在");
        if (switched) {
          if (
            root.execution_state !== "ready" ||
            Number(root.scope_generation) !== switched.generation ||
            Number(root.branch_generation) !== switched.branchGeneration ||
            root.archived
          )
            throw new CodeUiRepositoryError(
              "command_conflict",
              "会话已改变，请重新选择权限。",
            );
          if (root.active_run_id && root.active_run_id === switched.runId) {
            const ceiling = state.runApprovalCeilings?.find(
              ([id]) => id === root.active_run_id,
            );
            if (ceiling) ceiling[1] = mode;
          }
          advanceInputScopes(
            state.inputs ?? [],
            switched,
            switched.generation,
            switched.previousMode,
            { mode, queue: snapshot.queue },
          );
        }
        const execution = resolveExecutionState(
          mode !== "plan" && snapshot.config.planEnabled
            ? { mode, planEnabled: true }
            : { mode },
          resolveExecutionState({
            mode: snapshot.config.mode,
            ...(snapshot.config.planEnabled !== undefined
              ? { planEnabled: snapshot.config.planEnabled }
              : {}),
          }),
        );
        snapshot.config = {
          ...snapshot.config,
          mode: protocol.commandPayloadSchemas.switchCollaborationMode.parse({
            mode: execution.mode,
          }).mode,
          planEnabled: execution.planEnabled,
        };
        snapshot.seq += 1;
        snapshot.revision += 1;
        return {
          state,
          ack: {
            commandId: envelope.commandId,
            status: "accepted",
            revisionAtDecision: snapshot.revision,
          },
        };
      },
    );
    for (const runId of activeInteractionRuns(loaded.root).values())
      change = ctx.deps.agentRuns.applyPermissionChange(runId, change);
    const ack = await change;
    return {
      result: ack,
      publish: async () => {
        await ctx.refreshTaskProjection(
          loaded.instanceId,
          loaded.project.path,
          loaded.project.projectId,
        );
        await ctx.notifyTask(
          user,
          loaded.project,
          loaded.root.id,
          "task_status_changed",
        );
      },
    };
  }

  async function resolveInteraction(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "交互命令缺少 Task 身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (loaded.root.root_directory !== workspacePath)
      throw new CodeUiRepositoryError(
        "not_found",
        "审批命令不属于当前 Task 目录",
      );
    const payload = protocol.commandPayloadSchemas.resolveInteraction.parse(
      envelope.payload,
    );
    const runId = loaded.entry.parent_session_id
      ? activeInteractionRuns(loaded.root).get(loaded.entry.id)
      : loaded.root.active_run_id;
    if (runId) await ctx.deps.agentRuns.waitForPermissionChange(runId);
    let resolution:
      | Awaited<ReturnType<PermissionService["resolve"]>>
      | UserInputResolutionResult
      | undefined;
    const ack = await ctx.deps.repository.applyScopeCommand(
      loaded.instanceId,
      { ...envelope, sessionId: loaded.root.id },
      codeUiCommandFingerprint(envelope),
      async (root) => {
        const question = ctx.userInputs?.find(
          loaded.instanceId,
          root.id,
          payload.interactionId,
        );
        const approval = ctx.deps.permissions?.find(
          loaded.instanceId,
          root.id,
          payload.interactionId,
        );
        const pending = question ?? approval;
        if (!pending) {
          resolution = { status: "rejected", reasonCode: "not_found" };
          return;
        }
        const ownerSessionId =
          pending.identity.agentId === "main"
            ? root.id
            : pending.identity.agentId;
        if (ownerSessionId !== loaded.entry.id)
          throw new CodeUiRepositoryError("not_found", "交互不属于该会话");
        const input = {
          interactionId: payload.interactionId,
          answer: payload.answer,
          binding: {
            instanceId: loaded.instanceId,
            taskId: root.id,
            runId: pending.identity.runId,
            scopeGeneration: Number(root.scope_generation),
            branchGeneration: Number(root.branch_generation),
            ...(approval?.identity.planningEpoch !== undefined
              ? {
                  planningEpoch: root.state?.planningEpoch ?? 0,
                  runId: root.active_run_id ?? "",
                }
              : {}),
          },
        };
        resolution = question
          ? await ctx.userInputs!.resolve(input)
          : await ctx.deps.permissions!.resolve(input);
      },
      (root) => ({
        state: root.state!,
        ack: {
          commandId: envelope.commandId,
          status:
            resolution?.status === "rejected"
              ? "rejected"
              : resolution?.status === "alreadyResolved"
                ? "noop"
                : "accepted",
          revisionAtDecision: Number(root.revision),
          ...(resolution && "reasonCode" in resolution
            ? { reasonCode: resolution.reasonCode }
            : {}),
        },
      }),
    );
    return { result: ack };
  }

  async function applyStopExecution(
    user: LocalActor,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "停止缺少会话身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    const payload = protocol.commandPayloadSchemas.stop.parse(envelope.payload);
    let targetChanged = false;
    const ack = await ctx.deps.repository.applyScopeCommand(
      loaded.instanceId,
      { ...envelope, sessionId: loaded.root.id },
      codeUiCommandFingerprint(envelope),
      async (root) => {
        const snapshot = root.state!.snapshots.find(
          (entry) => entry.sessionId === loaded.entry.id,
        );
        const groupActiveEntries =
          loaded.entry.id === root.id
            ? (root.state?.groupTurns ?? []).flatMap((turn) =>
                turn.activeRunIds.map((runId) => ({
                  turnId: turn.turnId,
                  runId,
                })),
              )
            : [];
        const execution =
          snapshot?.control.activeWorks.find(
            (work) =>
              work.kind === "primaryTurn" || work.kind === "foregroundSubagent",
          )?.foregroundExecutionId ??
          (loaded.entry.id === root.id
            ? (root.active_run_id ??
              groupActiveEntries[0]?.runId ??
              root.state!.inputs?.find((entry) => entry.status === "reserved")
                ?.previousRunId ??
              null)
            : null);
        const matchesGroupTarget =
          payload.expectedForegroundExecutionId !== undefined &&
          groupActiveEntries.some(
            (entry) => entry.runId === payload.expectedForegroundExecutionId,
          );
        if (
          payload.expectedForegroundExecutionId &&
          payload.expectedForegroundExecutionId !== execution &&
          !matchesGroupTarget
        ) {
          targetChanged = true;
          return;
        }
        if (!execution && groupActiveEntries.length === 0) return;
        const stopRunIds = [
          ...new Set([
            ...(execution ? [execution] : []),
            ...groupActiveEntries.map((entry) => entry.runId),
          ]),
        ];
        if (loaded.entry.id === root.id)
          await ctx.deps.repository.appendEvent(
            loaded.instanceId,
            root.id,
            {
              key: `input-stop:${envelope.clientId}/${envelope.commandId}`,
              fingerprint: codeUiCommandFingerprint(envelope),
              event: {
                type: "input.stop",
                execution: execution ?? stopRunIds[0]!,
                ...(groupActiveEntries.length > 0
                  ? { groupRunIds: stopRunIds }
                  : {}),
              },
            },
            (current) => {
              const state = structuredClone(current.state!);
              const currentSnapshot = state.snapshots.find(
                (entry) => entry.sessionId === current.id,
              )!;
              const activeExecution =
                currentSnapshot.control.activeWorks.find(
                  (work) =>
                    work.kind === "primaryTurn" ||
                    work.kind === "foregroundSubagent",
                )?.foregroundExecutionId ??
                current.active_run_id ??
                state.inputs?.find((entry) => entry.status === "reserved")
                  ?.previousRunId;
              const currentGroupMatch =
                payload.expectedForegroundExecutionId !== undefined &&
                (state.groupTurns ?? []).some((turn) =>
                  turn.activeRunIds.includes(
                    payload.expectedForegroundExecutionId!,
                  ),
                );
              if (
                payload.expectedForegroundExecutionId &&
                payload.expectedForegroundExecutionId !== activeExecution &&
                !currentGroupMatch
              )
                return { state, activeRunId: current.active_run_id };
              state.stopRequestedRuns = [
                ...new Set([...(state.stopRequestedRuns ?? []), ...stopRunIds]),
              ];
              // 尚未派发的权限选择与停止同一根锁失效；迟到CAS不能再次签发。
              for (const record of state.inputs ?? [])
                if (stopRunIds.includes(record.runId))
                  delete record.pendingScopeSelection;
              const stopped =
                state.inputs?.filter(
                  (entry) =>
                    entry.status === "reserved" &&
                    (!execution || entry.previousRunId === execution),
                ) ?? [];
              const settlements: CodeInputSettlement[] = stopped.map(
                (entry) => {
                  entry.status = "discarded";
                  currentSnapshot.pendingCommands =
                    currentSnapshot.pendingCommands.filter(
                      (pending) =>
                        pending.commandId !== entry.intent.sourceCommandId ||
                        pending.clientId !== entry.intent.clientId,
                    );
                  return {
                    clientId: entry.intent.clientId,
                    commandId: entry.intent.sourceCommandId,
                    ack: {
                      commandId: entry.intent.sourceCommandId,
                      status: "failed",
                      reasonCode: "fault.command.inputStopped",
                      revisionAtDecision: currentSnapshot.revision + 1,
                      result: {
                        type: "inputDisposition",
                        delivery: entry.intent.delivery.admitted,
                      },
                    },
                  };
                },
              );
              pauseTaskGoal(
                state,
                current.id,
                "user.stop",
                Date.now(),
                ctx.goals,
              );
              pauseInterruptedQueue(currentSnapshot.queue, "stopped");
              currentSnapshot.seq += 1;
              currentSnapshot.revision += 1;
              return { state, activeRunId: current.active_run_id, settlements };
            },
          );
        if (groupActiveEntries.length > 0) {
          await Promise.allSettled(
            stopRunIds.map((runId) =>
              ctx.deps.agentRuns.cancelRunAndWait(runId),
            ),
          );
          await ctx.deps.repository.appendEvent(
            loaded.instanceId,
            root.id,
            {
              key: `input-stop-completed:${envelope.clientId}/${envelope.commandId}`,
              fingerprint: codeUiCommandFingerprint(envelope),
              event: {
                type: "input.stopped",
                execution: execution ?? stopRunIds[0]!,
                groupRunIds: stopRunIds,
              },
            },
            (current) => {
              const currentSnapshot = current.state!.snapshots.find(
                (entry) => entry.sessionId === current.id,
              )!;
              const host = createCodeUiConversation({
                goals: ctx.goals,
                sessionId: current.id,
                workspacePath: current.root_directory!,
                config: currentSnapshot.config,
                state: current.state!,
                groupMembers: current.group_members,
              });
              const canceledAt = new Date().toISOString();
              // 群聊停止必须逐一结算所有仍活跃的成员 Run，确保 turnHeader 与 control 立即离开 running。
              const latestActive = (current.state?.groupTurns ?? []).flatMap(
                (turn) =>
                  turn.activeRunIds.map((runId) => ({
                    turnId: turn.turnId,
                    runId,
                  })),
              );
              for (const item of latestActive) {
                host.recordGroupEvent(item.turnId, {
                  type: "run.canceled",
                  runId: item.runId,
                  timestamp: canceledAt,
                });
              }
              const snap = host.getSnapshot();
              const nextActiveRunId =
                snap.control.phase === "running"
                  ? (snap.control.activeWorks.find(
                      (work) => work.foregroundExecutionId,
                    )?.foregroundExecutionId ?? null)
                  : null;
              return {
                state: host.exportState(),
                activeRunId: nextActiveRunId,
              };
            },
          );
          if (root.root_directory) {
            await ctx.refreshTaskProjection(
              loaded.instanceId,
              root.root_directory,
              root.project_id,
            );
          }
          return;
        }
        if (execution) await ctx.deps.agentRuns.cancelRunAndWait(execution);
        if (execution && loaded.entry.id === root.id)
          await ctx.deps.repository.appendEvent(
            loaded.instanceId,
            root.id,
            {
              key: `input-stop-completed:${envelope.clientId}/${envelope.commandId}`,
              fingerprint: codeUiCommandFingerprint(envelope),
              event: { type: "input.stopped", execution },
            },
            (current) => {
              const currentSnapshot = current.state!.snapshots.find(
                (entry) => entry.sessionId === current.id,
              )!;
              const host = createCodeUiConversation({
                goals: ctx.goals,
                sessionId: current.id,
                workspacePath: current.root_directory!,
                config: currentSnapshot.config,
                state: current.state!,
              });
              // 尚未派发的输入同样有关闭事实；已持久终态由原会话 reducer 拒绝重复或旧Run回绕。
              host.recordEvent({
                type: "run.canceled",
                runId: execution,
                timestamp: new Date().toISOString(),
              });
              return {
                state: host.exportState(),
                activeRunId:
                  current.active_run_id === execution
                    ? null
                    : current.active_run_id,
              };
            },
          );
      },
      (root) => ({
        state: null,
        ack: {
          commandId: envelope.commandId,
          status: targetChanged ? "noop" : "accepted",
          ...(targetChanged ? { reasonCode: "guard.stopTargetChanged" } : {}),
          revisionAtDecision: Number(root.revision),
        },
      }),
    );
    return { result: ack };
  }

  async function stopExecution(
    user: LocalActor,
    envelope: protocol.CommandEnvelope,
  ) {
    const key = JSON.stringify([
      user.instanceId,
      envelope.clientId,
      envelope.commandId,
    ]);
    const previous = ctx.stoppingCommands.get(key) ?? Promise.resolve();
    const next = previous.then(
      () => applyStopExecution(user, envelope),
      () => applyStopExecution(user, envelope),
    );
    ctx.stoppingCommands.set(key, next);
    try {
      return await next;
    } finally {
      if (ctx.stoppingCommands.get(key) === next)
        ctx.stoppingCommands.delete(key);
    }
  }

  async function deleteSession(
    user: LocalActor,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "删除缺少会话身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (loaded.entry.id !== loaded.root.id)
      throw new CodeUiRepositoryError(
        "not_found",
        "只能删除完整 Task，子会话随父 Task 一并删除。",
      );
    const revisionAtDecision = Number(loaded.root.revision) + 1;
    await ctx.deleteTask(user, loaded.root.id);
    return {
      result: protocol.commandAckSchema.parse({
        commandId: envelope.commandId,
        status: "accepted",
        revisionAtDecision,
      }),
    };
  }

  async function cancelBackgroundWork(
    user: LocalActor,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "后台停止缺少 Task 身份");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    const payload = protocol.commandPayloadSchemas.cancelBackgroundWork.parse(
      envelope.payload,
    );
    const ack = await ctx.deps.repository.applyScopeCommand(
      loaded.instanceId,
      { ...envelope, sessionId: loaded.root.id },
      codeUiCommandFingerprint(envelope),
      async (root) => {
        const context = taskWorkContextForRoot(user, root);
        const work = await ctx.deps.taskWork.find(context, payload.workId);
        if (
          !work ||
          work.scope.instanceId !== root.instance_id ||
          work.scope.projectId !== root.project_id ||
          work.scope.taskId !== root.id ||
          work.branchGeneration !== context.branchGeneration
        )
          throw new CodeUiRepositoryError(
            "not_found",
            "后台工作不属于当前 Task",
          );
        if (work.status === "running")
          await ctx.deps.taskWork.stop(
            context,
            payload.workId,
            "用户停止后台工作",
          );
      },
      (root) => ({
        state: root.state!,
        ack: {
          commandId: envelope.commandId,
          status: "accepted",
          revisionAtDecision: Number(root.revision),
        },
      }),
    );
    return { result: ack };
  }

  async function queueCommand(
    user: LocalActor,
    workspacePath: string,
    envelope: protocol.CommandEnvelope,
  ) {
    if (!envelope.sessionId)
      throw new CodeUiRepositoryError("not_found", "队列命令缺少Task身份。");
    const loaded = await ctx.loadConversation(user, envelope.sessionId);
    if (loaded.entry.parent_session_id || loaded.project.path !== workspacePath)
      throw new CodeUiRepositoryError(
        "not_found",
        "队列命令不属于根Task工作目录。",
      );
    let preparedEdit: PreparedQueueEdit | undefined;
    if (envelope.type === "editQueueItem") {
      const edit = protocol.commandPayloadSchemas.editQueueItem.parse(
        envelope.payload,
      );
      if (edit.attachments !== undefined || edit.modelSelection !== undefined) {
        const replay = await ctx.verifiedInputReplay(
          loaded.instanceId,
          envelope,
        );
        if (replay) return { result: replay };
        const lock = loaded.host
          .getSnapshot()
          .queue.items.find(
            (item) => item.queueItemId === edit.queueItemId,
          )?.editLock;
        if (
          lock &&
          lock.editorId === edit.editorId &&
          lock.clientId === envelope.clientId
        ) {
          const attachmentsService = ctx.getAttachments();
          if (edit.attachments?.length && !attachmentsService)
            throw new CodeAttachmentError(
              "fault.attachment.unavailable",
              "Code附件存储不可用。",
              503,
            );
          if (edit.attachments?.length) ctx.markAttachmentsUsed();
          const [attachments, model] = await Promise.all([
            edit.attachments?.length
              ? attachmentsService!.readForInput(
                  user,
                  loaded.root.id,
                  edit.attachments,
                )
              : undefined,
            edit.modelSelection
              ? ctx.prepareInputModel(user, edit.modelSelection)
              : undefined,
          ]);
          preparedEdit = {
            ...(edit.attachments !== undefined
              ? {
                  attachments:
                    attachments?.map((input) => input.attachment) ?? [],
                }
              : {}),
            ...(model ? { model } : {}),
          };
        }
      }
    }
    let dispatch: CodeAdmittedInput | undefined;
    const ack = await ctx.deps.repository.applyCommand(
      loaded.instanceId,
      envelope,
      codeUiCommandFingerprint(envelope),
      (root) => {
        if (root.archived)
          throw new CodeUiRepositoryError(
            "command_conflict",
            "任务已归档，请恢复后再调整队列。",
          );
        if (
          root.execution_state !== "ready" &&
          (envelope.type === "sendQueuedNow" ||
            envelope.type === "setAutoDrain")
        )
          throw new CodeUiRepositoryError(
            "command_conflict",
            "任务权限尚未更新，请确认权限后再发送。",
          );
        const state = structuredClone(root.state!);
        const result = applyCodeQueueCommand(
          state,
          root,
          envelope,
          preparedEdit,
          ctx.deps.permissions?.getSettings().policy.sandbox.enabled !== false,
        );
        dispatch = result.dispatch;
        return {
          state,
          activeRunId: root.active_run_id,
          ack: result.ack,
          settlements: result.settlements,
        };
      },
    );
    return {
      result: ack,
      publish: async () => {
        await ctx.refreshTaskProjection(
          loaded.instanceId,
          workspacePath,
          loaded.project.projectId,
        );
        if (
          ack.status === "accepted" &&
          dispatch &&
          (await ctx.preemptInput(user, loaded.root.id, dispatch))
        ) {
          const started = await ctx.dispatchQueuedInput(
            user,
            loaded.project,
            loaded.root.id,
            dispatch,
          );
          await started?.completion;
          return;
        }
        // 撤回和排序只改变消息列表。只有恢复队列和结束编辑能解除队首等待。
        if (
          ack.status === "accepted" &&
          (envelope.type === "setAutoDrain" ||
            envelope.type === "editQueueItem" ||
            envelope.type === "releaseQueueItemEdit")
        )
          await ctx.drainQueuedInput(user, loaded.root.id);
      },
    };
  }

  async function transportRpc(
    user: LocalActor,
    connectionId: string | undefined,
    method: string,
    args: unknown[],
  ): Promise<{ result: unknown; publish?: () => Promise<void> } | null> {
    const workspace = await ctx.deps.localInstance.resolve(user);
    if (connectionId !== undefined)
      ctx.connections.require(
        workspace.instanceId,
        connectionId,
        false,
        user.accessClientId,
      );
    if (method === "helloConversationV4")
      return {
        result: ctx.connections.require(
          workspace.instanceId,
          connectionId,
          false,
        ).hello,
      };
    if (method === "initializeConversationV4") {
      ctx.connections.initialize(workspace.instanceId, connectionId, args[0]);
      return { result: null };
    }
    if (
      method === "subscribeWorkspaceConfigV4" ||
      method === "resyncWorkspaceConfigV4" ||
      method === "unsubscribeWorkspaceConfigV4"
    ) {
      const connection = ctx.connections.require(
        workspace.instanceId,
        connectionId,
        true,
        user.accessClientId,
      );
      return ctx.workspaceConfig.call(user, method, args, {
        instanceId: workspace.instanceId,
        connectionId: connection.hello.connectionId,
      });
    }
    const attachmentsService = ctx.getAttachments();
    if (attachmentsService && isCodeAttachmentRpc(method)) {
      ctx.connections.require(workspace.instanceId, connectionId, false);
      ctx.markAttachmentsUsed();
      const prepared = await codeAttachmentsRpc(
        attachmentsService,
        user,
        method,
        args,
        connectionId ?? "",
      );
      return prepared;
    }
    const target = args[0] as {
      workspacePath: string;
      sessionId?: string;
      subscriptionId?: string;
      projectId?: string;
      workspaceIdentity?: string;
    };
    if (method === "subscribeConversationV4") {
      const params = protocol.subscribeParamsSchema.parse({
        topic: target.sessionId
          ? protocol.conversationTopic(target.sessionId)
          : undefined,
      });
      const sessionId = protocol.parseConversationTopic(params.topic);
      if (!sessionId)
        throw new CodeUiRepositoryError("not_found", "Code 会话 topic 无效");
      const project = (await ctx.loadConversation(user, sessionId)).project;
      if (target.projectId && target.projectId !== project.projectId)
        throw new CodeUiRepositoryError(
          "not_found",
          "会话不属于指定 Code 项目。",
        );
      const read = async () => {
        const loaded = await ctx.loadConversation(user, sessionId);
        if (loaded.project.projectId !== project.projectId)
          throw new CodeUiRepositoryError(
            "not_found",
            "会话不属于该 Code 工作目录",
          );
        const snapshot = loaded.host.getSnapshot(sessionId);
        await ctx.historyEdit.decorate(user, loaded, snapshot);
        await ctx.historyFork.decorate(user, loaded, snapshot);
        if (connectionId && sessionId === loaded.root.id) {
          const goal = loaded.root.state?.goalRecord;
          await ctx.connections.send(workspace.instanceId, connectionId, {
            event: "service",
            service: "zcodeAgentService",
            name: "onGoalControlState",
            data: {
              taskId: sessionId,
              goal: goal
                ? { goalId: goal.goalId, revision: goal.revision }
                : null,
            },
          });
        }
        return {
          snapshot,
          seq: snapshot.seq,
          taskScopeGeneration: Number(loaded.root.scope_generation),
        };
      };
      return ctx.connections.subscribe(workspace.instanceId, connectionId, {
        topic: params.topic,
        workspacePath: project.path,
        projectId: project.projectId,
        read,
      });
    }
    if (method === "subscribeSessionsIndexV4") {
      const project = await ctx.requireWorkspace(
        user,
        target.projectId ?? target.workspacePath,
      );
      const subscriptionPath = target.workspacePath;
      const qualifiedIdentity = JSON.stringify([
        project.projectId,
        subscriptionPath,
      ]);
      if (
        target.workspaceIdentity &&
        target.workspaceIdentity !== qualifiedIdentity
      )
        throw new CodeUiRepositoryError(
          "not_found",
          "会话索引身份与Project固定目录不匹配。",
        );
      if (
        target.workspaceIdentity &&
        project.path !== subscriptionPath &&
        !(await ctx.deps.repository.listRoots(workspace.instanceId)).some(
          (entry) =>
            entry.project_id === project.projectId &&
            entry.root_directory === subscriptionPath &&
            !entry.deleted_at &&
            !entry.parent_session_id,
        )
      )
        throw new CodeUiRepositoryError(
          "not_found",
          "会话索引目录没有当前Project或Task来源。",
        );
      const read = async () => ({
        snapshot: await ctx.sessionsIndex(
          user,
          subscriptionPath,
          project.projectId,
          target.workspaceIdentity,
        ),
        seq: await ctx.deps.repository.listVersion(
          workspace.instanceId,
          project.projectId,
        ),
      });
      return ctx.connections.subscribe(workspace.instanceId, connectionId, {
        topic: protocol.sessionsIndexTopic(
          target.workspaceIdentity ?? subscriptionPath,
        ),
        workspacePath: subscriptionPath,
        projectId: project.projectId,
        read,
      });
    }
    if (
      method === "resyncConversationV4" ||
      method === "resyncSessionsIndexV4"
    ) {
      const value = target as unknown as protocol.ConversationResyncParams;
      const params = protocol.conversationResyncParamsSchema.parse({
        subscriptionId: value.subscriptionId,
        base: value.base,
        ...(value.forceSnapshot !== undefined
          ? { forceSnapshot: value.forceSnapshot }
          : {}),
      });
      return ctx.connections.resync(workspace.instanceId, connectionId, params);
    }
    if (
      method === "unsubscribeConversationV4" ||
      method === "unsubscribeSessionsIndexV4"
    ) {
      if (!target.subscriptionId)
        throw new CodeUiRepositoryError("not_found", "Code 订阅身份缺失");
      ctx.connections.unsubscribe(
        workspace.instanceId,
        connectionId,
        target.subscriptionId,
      );
      return { result: null };
    }
    if (method === "queryConversationCommandsV4") {
      const params = args[0] as protocol.CommandsQueryParams;
      const parsed = protocol.commandsQueryParamsSchema.parse({
        commands: params.commands,
        ...(params.clock ? { clock: true } : {}),
      });
      const clientId = ctx.connections.require(
        workspace.instanceId,
        connectionId,
      ).client!.clientId;
      return {
        result: await ctx.deps.repository.queryCommands(
          workspace.instanceId,
          clientId,
          parsed.commands,
        ),
      };
    }
    if (method === "conversationRowsRangeV4") {
      const parsed = protocol.v4ConversationRowsRangeParamsSchema.parse(
        args[0],
      );
      const snapshot = await ctx.getSnapshot(user, parsed.sessionId);
      const rows = snapshot.rows.window.filter(
        (row) =>
          parsed.beforeRowId === undefined || row.rowId < parsed.beforeRowId,
      );
      return {
        result: protocol.v4ConversationRowsRangeResultSchema.parse({
          rows: rows.slice(-parsed.limit),
          atSeq: snapshot.seq,
          atRevision: snapshot.revision,
          atLogEpoch: snapshot.logEpoch,
          hasMore: rows.length > parsed.limit,
        }),
      };
    }
    if (method === "conversationWorkflowRunsV4") {
      const sessionId = requireReadableSessionId(args[0], "workflow run 查询");
      await ctx.getSnapshot(user, sessionId);
      return {
        result: protocol.v4ConversationWorkflowRunsResultSchema.parse({
          runs: [],
        }),
      };
    }
    if (method === "conversationPlansV4") {
      const sessionId = requireReadableSessionId(args[0], "计划目录查询");
      const snapshot = await ctx.getSnapshot(user, sessionId);
      return {
        result: protocol.v4ConversationPlansResultSchema.parse({
          plans: [],
          atSeq: snapshot.seq,
          atLogEpoch: snapshot.logEpoch,
        }),
      };
    }
    if (method === "backgroundBashOutputV4")
      return ctx.backgroundOutput.query(user, args[0]);
    if (method === "listSessionSubagents") {
      const value = args[0] as {
        sessionId: string;
        endedLimit?: number;
        endedCursor?: string;
      };
      const parsed = zcodeSessionSubagentsParamsSchema.parse({
        sessionId: value.sessionId,
        ...(value.endedLimit !== undefined
          ? { endedLimit: value.endedLimit }
          : {}),
        ...(value.endedCursor !== undefined
          ? { endedCursor: value.endedCursor }
          : {}),
      });
      const loaded = await ctx.loadConversation(user, parsed.sessionId);
      if (
        target.workspacePath !== loaded.project.path ||
        (target.projectId && target.projectId !== loaded.project.projectId) ||
        (target.workspaceIdentity &&
          target.workspaceIdentity !==
            JSON.stringify([loaded.project.projectId, loaded.project.path]))
      )
        throw new CodeUiRepositoryError(
          "not_found",
          "子会话目录不属于当前Task固定工作目录。",
        );
      return {
        result: listCodeSessionSubagents(
          loaded.host.getSnapshot(parsed.sessionId),
          loaded.root.state?.snapshots ?? [],
          parsed,
        ),
      };
    }
    if (method === "conversationFileRewindPreviewV4")
      return ctx.fileHistory.preview(
        user,
        args[0] as Parameters<typeof ctx.fileHistory.preview>[1],
      );
    if (method === "conversationFileChangesV4") {
      const value = args[0] as protocol.V4ConversationFileChangesParams;
      const parsed = protocol.v4ConversationFileChangesParamsSchema.parse({
        sessionId: value.sessionId,
        target: value.target,
        baseRevision: value.baseRevision,
        baseLogEpoch: value.baseLogEpoch,
      });
      const loaded = await ctx.loadConversation(user, parsed.sessionId);
      const identity = JSON.stringify([
        loaded.project.projectId,
        loaded.project.path,
      ]);
      if (
        target.workspacePath !== loaded.project.path ||
        (target.projectId && target.projectId !== loaded.project.projectId) ||
        (target.workspaceIdentity && target.workspaceIdentity !== identity)
      )
        throw new CodeUiRepositoryError(
          "not_found",
          "文件变更不属于该Project与Task固定目录。",
        );
      const snapshot = loaded.host.getSnapshot(parsed.sessionId);
      const header = requireFileChangesTarget(snapshot, parsed);
      const limits = await ctx.deps.settings.getInstanceSettings(
        user,
        loaded.instanceId,
      );
      const childDetails = loaded.root.state?.inheritedSessions?.find(
        (session) => session.owner.sessionId === parsed.sessionId,
      );
      if (childDetails) {
        if (
          childDetails.owner.instanceId !== loaded.instanceId ||
          childDetails.owner.projectId !== loaded.root.project_id ||
          childDetails.owner.taskId !== loaded.root.id
        )
          throw new CodeUiRepositoryError(
            "not_found",
            "子历史详情不属于当前Task。",
          );
        const stored = requireStoredFileChanges(
          childDetails.fileChanges.find((file) => file.turnId === header.turnId)
            ?.details,
          {
            maxEvents: limits.codeSearchMaxResults,
            maxBytes: limits.codePatchMaxBytes,
          },
        );
        if (stored) return { result: stored };
      }
      const owned = loaded.root.state?.inheritedHistory?.some(
        (turn) => turn.owner.turnId === header.turnId,
      )
        ? await createCodeUiOwnedHistory(ctx.deps).resolve(
            user,
            loaded.root,
            header.turnId,
          )
        : null;
      const inherited =
        owned &&
        requireHistoryFileChanges(owned, {
          maxEvents: limits.codeSearchMaxResults,
          maxBytes: limits.codePatchMaxBytes,
        });
      if (inherited) return { result: inherited };
      const events = await ctx.deps.repository.readToolCompletions(
        loaded.instanceId,
        loaded.root.id,
        header.turnId,
        {
          maxEvents: limits.codeSearchMaxResults,
          maxBytes: limits.codePatchMaxBytes,
        },
      );
      return {
        result: protocol.v4ConversationFileChangesResultSchema.parse(
          collectTurnFileChanges(snapshot, header.turnId, events),
        ),
      };
    }
    if (method === "sendConversationCommandV4") {
      const [input] = conversationCommandArgsSchema.parse(args);
      const revokeSchema =
        protocol.commandPayloadSchemas.revokeWorkspaceHookTrust;
      const payloadSchema =
        input.envelope.type === "revokeWorkspaceHookTrust"
          ? z.union([
              revokeSchema.options[0].strict(),
              revokeSchema.options[1].strict(),
            ])
          : protocol.commandPayloadSchemas[input.envelope.type].strict();
      const payload = payloadSchema.parse(input.envelope.payload);
      const parsed = protocol.parseCommandEnvelope({
        ...input.envelope,
        payload,
      });
      if (!parsed.ok) throw parsed.error;
      const goalControl = input.goalControl;
      const requestedMode = input.executionMode;
      if (requestedMode === "loop")
        throw new CodeUiRepositoryError(
          "command_conflict",
          "循环模式已停用，请重新选择执行方式。",
        );
      if (connectionId) {
        const bound = ctx.connections.require(
          workspace.instanceId,
          connectionId,
        );
        if (bound.client!.clientId !== parsed.envelope.clientId)
          throw new CodeUiRepositoryError(
            "command_conflict",
            "Code 命令不属于握手客户端",
          );
      }
      if (parsed.envelope.type === "createSession")
        return ctx.prepareSessionCreation(user, parsed.envelope);
      if (parsed.envelope.sessionId) {
        const historical = await ctx.loadConversation(
          user,
          parsed.envelope.sessionId,
        );
        if (
          historical.root.state?.inheritedSessions?.some(
            (session) => session.owner.sessionId === historical.entry.id,
          )
        )
          return {
            result: protocol.commandAckSchema.parse({
              commandId: parsed.envelope.commandId,
              status: "rejected",
              reasonCode: "guard.historicalSessionReadOnly",
              message:
                "此子会话是分叉截点的只读历史，不继承运行、审批或文件恢复权限。",
              revisionAtDecision: historical.host.getSnapshot(
                historical.entry.id,
              ).revision,
            }),
          };
      }
      if (
        parsed.envelope.type === "sendText" ||
        parsed.envelope.type === "sendGoalCommand" ||
        parsed.envelope.type === "compact"
      )
        return ctx.sendText(
          user,
          input.workspacePath,
          parsed.envelope,
          goalControl,
          requestedMode,
        );
      if (
        parsed.envelope.type === "editUserQuery" ||
        parsed.envelope.type === "retryTurn"
      )
        return ctx.historyEdit.command(user, target, parsed.envelope);
      if (parsed.envelope.type === "forkAssistant")
        return ctx.historyFork.command(user, target, parsed.envelope);
      if (parsed.envelope.type === "applyFileRewind")
        return ctx.fileHistory.command(user, target, parsed.envelope);
      if (CODE_QUEUE_COMMANDS.has(parsed.envelope.type))
        return queueCommand(user, input.workspacePath, parsed.envelope);
      if (parsed.envelope.type === "switchCollaborationMode")
        return switchMode(user, input.workspacePath, parsed.envelope);
      if (parsed.envelope.type === "setFollowupMode")
        return setFollowupMode(user, input.workspacePath, parsed.envelope);
      if (parsed.envelope.type === "renameSession")
        return renameSession(user, input.workspacePath, parsed.envelope);
      if (parsed.envelope.type === "resolveInteraction")
        return resolveInteraction(user, input.workspacePath, parsed.envelope);
      if (
        parsed.envelope.type === "pauseGoal" ||
        parsed.envelope.type === "resumeGoal"
      )
        return goalCommand(
          user,
          input.workspacePath,
          parsed.envelope,
          goalControl,
        );
      if (parsed.envelope.type === "deleteSession")
        return deleteSession(user, parsed.envelope);
      if (parsed.envelope.type === "stop")
        return stopExecution(user, parsed.envelope);
      if (parsed.envelope.type === "cancelBackgroundWork")
        return cancelBackgroundWork(user, parsed.envelope);
    }
    return null;
  }

  return {
    hostRpc,
    transportRpc,
    queueCommand,
    stopExecution,
    resumeGoal,
  };
}
