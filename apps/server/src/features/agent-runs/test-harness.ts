import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import type { AgentContextHistory } from "../../agent/context-history.js";
import { createFirstPartyContextBranchService } from "../../agent/engine/branch-service.js";
import { runEngineTurn } from "../../agent/engine/loop.js";
import { createFirstPartyAgentProvider } from "../../agent/engine/provider.js";
import type { EnginePlugin } from "../../agent/engine/types.js";
import { createAgentPersistenceService } from "../../agent/persistence/index.js";
import { createAgentRunService } from "../../agent/runtime.js";
import { loadServerEnv } from "../../config/env.js";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmMessage,
  LlmRequest,
} from "../../providers/llm/types.js";
import { createLocalFsBlobStore } from "../blob/providers/local-fs.js";
import { createChatRepository } from "../chat/repository.js";
import { createThreadService } from "../chat/thread-service.js";
import { createCheckpointService } from "../checkpoints/checkpoint-service.js";
import { createCheckpointRepository } from "../checkpoints/repository.js";
import {
  createShadowGitClient,
  type ExecShadowGit,
} from "../checkpoints/shadow-git-client.js";
import { createScopeRepository } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { acquireTaskFileRestoreBarrier } from "../execution/scoped-filesystem.js";
import { createTaskWorkManager } from "../task-work/service.js";
import type { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createMemoryTaskWorkStore } from "../task-work/test-store.js";
import type { TaskWorkContext } from "../task-work/types.js";
import { createAgentRunMetadataService } from "./agent-run-service.js";
import { createAgentRunRepository } from "./repository.js";

export async function prepareHarnessTask(
  database: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
) {
  const scope = database.context.scope;
  const actor = database.actor;
  const threadId = `boundary-thread-${randomUUID()}`;
  await database.persistence
    .forInstance(scope.instanceId)
    .execute(
      "insert into public.chat_sessions (id,instance_id,project_id,mode,created_by_client_id,thread_id) values ($1,:instance,$2,'code',$3,$4)",
      [scope.taskId, scope.projectId, actor.accessClientId, threadId],
    );
  await database.persistence
    .forInstance(scope.instanceId)
    .execute(
      "update public.code_ui_sessions set chat_session_id=$1 where instance_id=:instance and id=$1",
      [scope.taskId],
    );
  const localInstance = database.localInstance;
  const threads = createThreadService({
    repository: createChatRepository(database.persistence),
    localInstance,
  });
  const metadata = () =>
    createAgentRunMetadataService({
      repository: createAgentRunRepository(database.persistence),
      localInstance,
      threadService: threads,
    });
  return { scope, actor, threadId, localInstance, threads, metadata };
}

export class BoundaryModel implements LlmClient {
  readonly protocol = "openai-compatible" as const;
  readonly model = "boundary-model";
  readonly requests: LlmMessage[][] = [];
  constructor(
    private readonly beforeReply?: (signal?: AbortSignal) => Promise<void>,
  ) {}
  async complete(request: LlmRequest): Promise<LlmCompletionResult> {
    this.requests.push([...request.messages]);
    await this.beforeReply?.(request.signal);
    return {
      assistantMessage: {
        role: "assistant",
        content: [{ type: "text", text: "完成" }],
      },
      stopReason: "stop",
      usage: { inputTokens: 0, outputTokens: 0 },
      usageObserved: false,
    };
  }
  async *stream(
    request: LlmRequest,
  ): AsyncIterable<import("../../providers/llm/types.js").LlmStreamEvent> {
    const result = await this.complete(request);
    for (const part of result.assistantMessage.content) {
      if (part.type === "text") yield { type: "text_delta", delta: part.text };
    }
    if (result.usageObserved !== false)
      yield { type: "usage", usage: result.usage };
    yield { type: "done", ...result };
  }
}

export async function createHarness(
  database: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
  controlledModel?: BoundaryModel,
  checkpointHooks?: Parameters<
    typeof createAgentRunService
  >[0]["checkpointHooks"],
  singleAttempt = false,
  runtimeOptions?: Pick<
    Parameters<typeof createAgentRunService>[0],
    | "runtimeProvider"
    | "settingsService"
    | "agentPersistenceService"
    | "contextBranchProvider"
    | "emitPreStep"
    | "runUsage"
    | "runExtensions"
    | "tools"
    | "contextHistoryArchives"
  >,
) {
  const { scope, actor, threadId, localInstance, threads, metadata } =
    await prepareHarnessTask(database);
  const executionScopes = createExecutionScopes({
    repository: createScopeRepository(database.persistence),
    localInstance,
  });
  const handle = await executionScopes.openTask(actor, scope.taskId);
  const context: TaskWorkContext = {
    ...database.context,
    actor,
    agentId: handle.agentId,
  };
  const work = createTaskWorkManager({
    store: createMemoryTaskWorkStore([context]),
    executionHostId: database.directory,
    resolveMaxConcurrent: async () => 4,
  });
  const model = controlledModel ?? new BoundaryModel();
  const service = metadata();
  const persistence =
    runtimeOptions?.agentPersistenceService ??
    createAgentPersistenceService({});
  const env = loadServerEnv({
    agentBackendMode: "filesystem",
    agentFilesRoot: database.directory,
  });
  const runtime = createAgentRunService({
    blob: {} as never,
    localInstance,
    env,
    model,
    agentPersistenceService: persistence,
    contextBranchProvider: createFirstPartyContextBranchService({
      eventStoreFor: (id) => persistence.eventStoreFor(id),
      resolveDefaultInstanceId: () => actor.instanceId,
    }),
    agentRunMetadataService: service,
    ...(checkpointHooks ? { checkpointHooks } : {}),
    ...(singleAttempt
      ? {
          settingsService: {
            getInstanceSettings: async () =>
              instanceSettingsSchema.parse({ llmRequestMaxRetries: 1 }),
          },
        }
      : {}),
    ...runtimeOptions,
    taskWork: work,
    resolveTaskWorkContext: async (_actor, current, runId) => ({
      ...context,
      scope: current.describe(),
      runId,
    }),
    resolveCodeApprovalMode: async () => ({
      mode: "build",
      scopeGeneration: scope.generation,
      branchGeneration: 1,
    }),
  });
  return {
    scope,
    actor,
    threadId,
    metadata,
    persistence,
    env,
    handle,
    localInstance,
    threads,
    executionScopes,
    model,
    service,
    runtime,
    work,
  };
}

/** Git存储语义的真实进程边界；不把它声明成ProcessSandbox enforcement证据。 */
const executeGit: ExecShadowGit = async (args, directory, input) => {
  try {
    return {
      code: 0,
      stderr: "",
      stdout: execFileSync("git", ["--no-optional-locks", ...args], {
        cwd: directory.workTree,
        env: {
          ...process.env,
          GIT_DIR: directory.gitDir,
          GIT_WORK_TREE: directory.workTree,
        },
        encoding: "utf8",
        ...(input === undefined ? {} : { input }),
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      }),
    };
  } catch (error) {
    const failed = error as { status?: number; stderr?: Buffer };
    return {
      code: failed.status ?? 1,
      stdout: "",
      stderr: failed.stderr?.toString() ?? "Git失败",
    };
  }
};

export function createSnapshots(
  database: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
) {
  const git = createShadowGitClient({
    exec: executeGit,
    writeTextFile: (path, text) => writeFile(path, text, "utf8"),
  });
  return createCheckpointService({
    repository: createCheckpointRepository(database.persistence),
    gitForScope: async () => git,
    gitSource: "system",
    checkpointRoot: join(database.directory, "private-checkpoints"),
    files: {
      observe: (scope, path) => scope.backend.observeBinary(path),
      commit: async (scope, entries, beforeCommit) => {
        const result = await scope.backend.commitBatch(entries, beforeCommit);
        if (!result.complete || !result.newScope)
          throw new Error("私有快照fixture文件提交未完成");
        return result.newScope;
      },
    },
    acquireRestoreBarrier: acquireTaskFileRestoreBarrier,
    onBeforeRestore: async () => {
      throw new Error("本fixture只验证捕获，不允许恢复");
    },
    onAfterRestore: async () => {},
  });
}

/** Real PG event store with an isolated on-disk content store. */
export function createHarnessPersistence(
  database: Awaited<ReturnType<typeof createTaskWorkDatabase>>,
  databaseUrl = database.connectionString,
) {
  return createAgentPersistenceService(
    { databaseUrl },
    {
      blob: createLocalFsBlobStore({
        rootDir: join(database.directory, "harness-content"),
        publicBaseUrl: "http://localhost",
        signingSecret: "fixture",
      }),
    },
  );
}

/** Seed ordered history through the event ledger, then issue a real first-party model turn. */
export async function seedHarnessHistory(
  harness: Awaited<ReturnType<typeof createHarness>>,
  history: readonly Exclude<LlmMessage, { role: "toolResult" }>[],
  plugins: readonly EnginePlugin[] = [],
): Promise<AgentContextHistory> {
  const { threadId, actor, persistence, model } = harness;
  const eventStore = await persistence.eventStoreFor(actor.instanceId);
  await eventStore.appendBatch(
    threadId,
    history.map((message) =>
      message.role === "user"
        ? { type: "user_message", payload: message }
        : { type: "assistant_message", payload: message },
    ),
  );
  const llm = model;
  const outcome = await runEngineTurn({
    instanceId: actor.instanceId,
    threadId,
    eventStore,
    llm,
    systemPrompt: "隔离历史",
    plugins,
  });
  if (outcome.reason !== "stop") throw new Error("历史 seed 未完成");
  const session = await createFirstPartyAgentProvider(() => ({
    eventStore,
    instanceId: actor.instanceId,
    threadId,
    llm,
    preset: "code",
  })).open({
    runId: randomUUID(),
    sessionId: harness.scope.taskId,
    conversationId: harness.scope.taskId,
    systemPrompt: "隔离历史",
    tools: {
      catalog: [],
      execute: async () => {
        throw new Error("seed 不执行工具");
      },
    },
  });
  if (!session.contextHistory) throw new Error("缺少第一方历史端口");
  return session.contextHistory;
}
