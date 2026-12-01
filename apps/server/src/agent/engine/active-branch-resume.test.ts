import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { createAgentRunMetadataService } from "../../features/agent-runs/agent-run-service.js";
import type { AgentRunRepository } from "../../features/agent-runs/repository.js";
import type { AgentTurnBoundary } from "../../features/agent-runs/types.js";
import { createExecutionScopes } from "../../features/execution/scope-service.js";
import { createTaskWorkManager } from "../../features/task-work/service.js";
import { createMemoryTaskWorkStore } from "../../features/task-work/test-store.js";
import type { TaskWorkContext } from "../../features/task-work/types.js";
import { createAgentPersistenceService } from "../persistence/index.js";
import { createAgentRunService } from "../runtime.js";
import {
  createRuntimeTestInstance,
  RUNTIME_TEST_ACTOR,
} from "../runtime-test-fixtures.js";
import { MemoryAgentEventStore } from "./event-store.js";
import { modelFixture, reply } from "./test-llm.js";

async function collect(iterable: AsyncIterable<StreamEvent>) {
  const items: StreamEvent[] = [];
  for await (const item of iterable) items.push(item);
  return items;
}

function createTurnBoundaryMetadataFixture(options: {
  sessionId: string;
  projectId: string;
  initialThreadId: string;
  otherActiveSessions?: Array<{ sessionId: string; threadId: string }>;
}) {
  const chatSessions = new Map<string, string>([
    [options.sessionId, options.initialThreadId],
    ...(options.otherActiveSessions ?? []).map((item): [string, string] => [
      item.sessionId,
      item.threadId,
    ]),
  ]);
  const agentRuns = new Map<
    string,
    { sessionId: string; threadId: string; status: string }
  >();
  const boundaries = new Map<string, AgentTurnBoundary>();
  const localInstance = createRuntimeTestInstance();

  const repository: AgentRunRepository = {
    async insert(input) {
      agentRuns.set(input.runId, {
        sessionId: input.sessionId,
        threadId: input.threadId,
        status: input.status,
      });
    },
    async updateById(runId, patch) {
      const existing = agentRuns.get(runId);
      if (!existing) return 0;
      if (typeof patch.status === "string") existing.status = patch.status;
      return 1;
    },
    async rebindRunThread(input) {
      if (input.expectedThreadId === input.targetThreadId) return true;
      const run = agentRuns.get(input.runId);
      const sessionThread = chatSessions.get(input.sessionId);
      if (
        !run ||
        run.sessionId !== input.sessionId ||
        run.threadId !== input.expectedThreadId ||
        sessionThread !== input.expectedThreadId
      ) {
        return false;
      }
      for (const [id, thread] of chatSessions) {
        if (id !== input.sessionId && thread === input.targetThreadId) {
          return false;
        }
      }
      chatSessions.set(input.sessionId, input.targetThreadId);
      run.threadId = input.targetThreadId;
      return true;
    },
    async recordTurnBoundary(input) {
      const run = agentRuns.get(input.runId);
      const sessionThread = chatSessions.get(input.taskId);
      // 复刻 Postgres repository 严格约束：r.thread_id === $6 && c.thread_id === $6。
      if (
        !run ||
        run.sessionId !== input.taskId ||
        run.threadId !== input.threadId ||
        sessionThread !== input.threadId
      ) {
        return false;
      }
      const key = `${input.runId}:${input.phase}`;
      const existing = boundaries.get(key);
      if (existing) {
        return JSON.stringify(existing) === JSON.stringify(input);
      }
      boundaries.set(key, structuredClone(input));
      return true;
    },
    async getTurnBoundaries(input) {
      const run = agentRuns.get(input.runId);
      const sessionThread = chatSessions.get(input.taskId);
      if (
        !run ||
        run.threadId !== input.threadId ||
        sessionThread !== input.threadId
      ) {
        return { pre: null, post: null };
      }
      return {
        pre: boundaries.get(`${input.runId}:pre`) ?? null,
        post: boundaries.get(`${input.runId}:post`) ?? null,
      };
    },
    async reconcileInterrupted() {
      return 0;
    },
    async workspaceActivity() {
      return { runs: 0, totalSeconds: 0 };
    },
    async latestForSession() {
      return null;
    },
  };

  const metadata = createAgentRunMetadataService({
    repository,
    localInstance,
    threadService: {
      async resolveOwnedSessionThread(_actor, sessionId) {
        const threadId = chatSessions.get(sessionId);
        if (!threadId) throw new Error("not found");
        return {
          sessionId,
          threadId,
          projectId: options.projectId,
          mode: "code",
        };
      },
    },
  });

  return { localInstance, metadata, chatSessions, agentRuns };
}

async function openMainScope(
  localInstance: ReturnType<typeof createRuntimeTestInstance>,
  projectId: string,
  taskId: string,
  rootDirectory: string,
) {
  const scopes = createExecutionScopes({
    localInstance,
    repository: {
      async load(instanceId, id) {
        if (instanceId !== RUNTIME_TEST_ACTOR.instanceId || id !== taskId) {
          return null;
        }
        return {
          preset: "code",
          state: "ready",
          branchGeneration: 1,
          scope: {
            instanceId,
            projectId,
            taskId,
            generation: 1,
            rootDirectory,
            additionalDirectories: [],
            sandboxMode: "workspace-write",
          },
        };
      },
    },
  });
  return scopes.openTask(RUNTIME_TEST_ACTOR, taskId);
}

describe("活跃分支续跑衔接", () => {
  it("MemoryAgentEventStore.resolveActiveBranchId 在未切换或活跃分支撤销后返回 null", async () => {
    const store = new MemoryAgentEventStore();
    const seed = await store.append("root", {
      type: "user_message",
      payload: { role: "user", content: "起点" },
    });
    await store.cloneBranch(
      { threadId: "root", headEventId: seed.id },
      "branch-a",
      { preparation: true, boundaries: [] },
    );
    await store.finishPreparation(
      { threadId: "branch-a", headEventId: seed.id },
      "release",
    );

    expect(await store.resolveActiveBranchId("root")).toBeNull();
    await store.switchActiveBranch("root", "branch-a");
    expect(await store.resolveActiveBranchId("root")).toBe("branch-a");

    await store.revokeThread("branch-a");
    expect(await store.resolveActiveBranchId("root")).toBeNull();
  });

  it("切换活跃分支后续跑写入目标分支，读取目标分支历史且不污染原分支", async () => {
    const persistence = createAgentPersistenceService({});
    const store = await persistence.eventStoreFor(
      RUNTIME_TEST_ACTOR.instanceId,
    );
    const rootFirst = await store.append("root-thread", {
      type: "user_message",
      payload: { role: "user", content: "共享起点" },
    });
    await store.cloneBranch(
      { threadId: "root-thread", headEventId: rootFirst.id },
      "branch-target",
      { preparation: true, boundaries: [] },
    );
    await store.finishPreparation(
      { threadId: "branch-target", headEventId: rootFirst.id },
      "release",
    );
    // 原分支继续追加与目标分支分叉后的不同对话内容。
    await store.append("root-thread", {
      type: "assistant_message",
      payload: {
        role: "assistant",
        content: [{ type: "text", text: "旧分支后续回复" }],
      },
    });
    await store.append("branch-target", {
      type: "assistant_message",
      payload: {
        role: "assistant",
        content: [{ type: "text", text: "目标分支历史回复" }],
      },
    });
    // 用户在分支树中把活跃分支切到 branch-target。
    await store.switchActiveBranch("root-thread", "branch-target");

    const model = await modelFixture((_hit, res) =>
      reply(res, "目标分支续跑新回复"),
    );

    const runtime = createAgentRunService({
      localInstance: createRuntimeTestInstance(),
      model: model.llm,
      blob: {} as never,
      agentPersistenceService: persistence,
      env: {
        agentBackendMode: "state",
        agentModel: "fixture",
        port: 0,
        version: "test",
        webOrigin: "http://127.0.0.1",
      },
    });

    const { runId } = runtime.createRun(
      {
        sessionId: randomUUID(),
        conversationId: randomUUID(),
        canvasId: randomUUID(),
        prompt: "沿活跃分支继续",
        preset: "design",
      },
      {
        actor: RUNTIME_TEST_ACTOR,
        // 宿主仍传会话主 threadId；runtime 必须先查询活跃分支指针并改写到 branch-target。
        threadId: "root-thread",
      },
    );

    const events = await collect(runtime.streamRun(runId));
    expect(events.at(-1)?.type).toBe("run.completed");

    // 校验发往模型的消息包含目标分支历史，不含旧分支分叉后的回复。
    expect(model.hits).toHaveLength(1);
    const serializedMessages = JSON.stringify(model.hits[0]?.body.messages);
    expect(serializedMessages).toContain("目标分支历史回复");
    expect(serializedMessages).toContain("沿活跃分支继续");
    expect(serializedMessages).not.toContain("旧分支后续回复");

    // 新事件写入 branch-target，root-thread 保持分叉前状态不被追加。
    const targetMessages = await store.readMessages("branch-target");
    expect(targetMessages.map((msg) => msg.content)).toContain(
      "沿活跃分支继续",
    );
    expect(
      targetMessages.some(
        (msg) =>
          msg.role === "assistant" &&
          Array.isArray(msg.content) &&
          msg.content.some(
            (part) =>
              part.type === "text" && part.text === "目标分支续跑新回复",
          ),
      ),
    ).toBe(true);

    const rootMessages = await store.readMessages("root-thread");
    expect(rootMessages.map((msg) => msg.content)).not.toContain(
      "沿活跃分支继续",
    );
  });

  it("切换活跃分支后续跑同步 agent_runs 与 chat_sessions 线程并正常保存 turn boundary", async () => {
    const dir = realpathSync(
      mkdtempSync(join(tmpdir(), "kfw-branch-boundary-")),
    );
    const persistence = createAgentPersistenceService({});
    const model = await modelFixture((_hit, res) =>
      reply(res, "分支边界续跑回复"),
    );
    try {
      const store = await persistence.eventStoreFor(
        RUNTIME_TEST_ACTOR.instanceId,
      );
      const seed = await store.append("root-thread", {
        type: "user_message",
        payload: { role: "user", content: "起点" },
      });
      await store.cloneBranch(
        { threadId: "root-thread", headEventId: seed.id },
        "branch-target",
        { preparation: true, boundaries: [] },
      );
      await store.finishPreparation(
        { threadId: "branch-target", headEventId: seed.id },
        "release",
      );
      await store.switchActiveBranch("root-thread", "branch-target");

      const projectId = randomUUID();
      const sessionId = randomUUID();
      const runId = randomUUID();
      const fixture = createTurnBoundaryMetadataFixture({
        sessionId,
        projectId,
        initialThreadId: "root-thread",
      });
      const scopeHandle = await openMainScope(
        fixture.localInstance,
        projectId,
        sessionId,
        dir,
      );
      const taskWorkContext: TaskWorkContext = {
        actor: RUNTIME_TEST_ACTOR,
        scope: scopeHandle.describe(),
        ownerKind: "code",
        agentId: scopeHandle.agentId,
        runId,
        branchGeneration: 1,
      };
      const taskWork = createTaskWorkManager({
        store: createMemoryTaskWorkStore([taskWorkContext]),
        executionHostId: dir,
        resolveMaxConcurrent: async () => 2,
      });
      await fixture.metadata.createAcceptedRun({
        runId,
        sessionId,
        threadId: "root-thread",
      });

      const runtime = createAgentRunService({
        localInstance: fixture.localInstance,
        model: model.llm,
        blob: {} as never,
        agentPersistenceService: persistence,
        agentRunMetadataService: fixture.metadata,
        taskWork,
        resolveTaskWorkContext: async (_actor, current, currentRunId) => ({
          ...taskWorkContext,
          scope: current.describe(),
          runId: currentRunId,
        }),
        resolveCodeApprovalMode: async () => ({
          mode: "build",
          scopeGeneration: scopeHandle.describe().generation,
          branchGeneration: 1,
        }),
        env: {
          agentBackendMode: "state",
          agentModel: "fixture",
          port: 0,
          version: "test",
          webOrigin: "http://127.0.0.1",
        },
      });

      runtime.createRun(
        {
          sessionId,
          conversationId: sessionId,
          taskId: sessionId,
          projectId,
          prompt: "沿切换分支保存边界",
          preset: "code",
        },
        {
          runId,
          actor: RUNTIME_TEST_ACTOR,
          threadId: "root-thread",
          scopeHandle,
        },
      );

      const events = await collect(runtime.streamRun(runId));
      expect(events.at(-1)?.type).toBe("run.completed");
      expect(fixture.chatSessions.get(sessionId)).toBe("branch-target");
      expect(fixture.agentRuns.get(runId)?.threadId).toBe("branch-target");

      const boundaries = await fixture.metadata.getOwnedTurnBoundaries(
        RUNTIME_TEST_ACTOR,
        { taskId: sessionId, runId },
      );
      expect(boundaries.pre).toMatchObject({
        runId,
        phase: "pre",
        threadId: "branch-target",
      });
      expect(boundaries.post).toMatchObject({
        runId,
        phase: "post",
        threadId: "branch-target",
        context: { status: "captured" },
      });
    } finally {
      await persistence.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("目标分支仍绑定在另一独立活跃会话时拒绝改写当前会话与写入目标分支", async () => {
    const dir = realpathSync(
      mkdtempSync(join(tmpdir(), "kfw-branch-isolated-")),
    );
    const persistence = createAgentPersistenceService({});
    const model = await modelFixture((_hit, res) =>
      reply(res, "原会话保持独立"),
    );
    try {
      const store = await persistence.eventStoreFor(
        RUNTIME_TEST_ACTOR.instanceId,
      );
      const seed = await store.append("root-thread", {
        type: "user_message",
        payload: { role: "user", content: "起点" },
      });
      await store.cloneBranch(
        { threadId: "root-thread", headEventId: seed.id },
        "forked-session-thread",
        { preparation: true, boundaries: [] },
      );
      await store.finishPreparation(
        { threadId: "forked-session-thread", headEventId: seed.id },
        "release",
      );
      await store.switchActiveBranch("root-thread", "forked-session-thread");

      const projectId = randomUUID();
      const sessionId = randomUUID();
      const otherSessionId = randomUUID();
      const runId = randomUUID();
      const fixture = createTurnBoundaryMetadataFixture({
        sessionId,
        projectId,
        initialThreadId: "root-thread",
        otherActiveSessions: [
          { sessionId: otherSessionId, threadId: "forked-session-thread" },
        ],
      });
      const scopeHandle = await openMainScope(
        fixture.localInstance,
        projectId,
        sessionId,
        dir,
      );
      const taskWorkContext: TaskWorkContext = {
        actor: RUNTIME_TEST_ACTOR,
        scope: scopeHandle.describe(),
        ownerKind: "code",
        agentId: scopeHandle.agentId,
        runId,
        branchGeneration: 1,
      };
      const taskWork = createTaskWorkManager({
        store: createMemoryTaskWorkStore([taskWorkContext]),
        executionHostId: dir,
        resolveMaxConcurrent: async () => 2,
      });
      await fixture.metadata.createAcceptedRun({
        runId,
        sessionId,
        threadId: "root-thread",
      });

      const runtime = createAgentRunService({
        localInstance: fixture.localInstance,
        model: model.llm,
        blob: {} as never,
        agentPersistenceService: persistence,
        agentRunMetadataService: fixture.metadata,
        taskWork,
        resolveTaskWorkContext: async (_actor, current, currentRunId) => ({
          ...taskWorkContext,
          scope: current.describe(),
          runId: currentRunId,
        }),
        resolveCodeApprovalMode: async () => ({
          mode: "build",
          scopeGeneration: scopeHandle.describe().generation,
          branchGeneration: 1,
        }),
        env: {
          agentBackendMode: "state",
          agentModel: "fixture",
          port: 0,
          version: "test",
          webOrigin: "http://127.0.0.1",
        },
      });

      runtime.createRun(
        {
          sessionId,
          conversationId: sessionId,
          taskId: sessionId,
          projectId,
          prompt: "不能写脏独立会话",
          preset: "code",
        },
        {
          runId,
          actor: RUNTIME_TEST_ACTOR,
          threadId: "root-thread",
          scopeHandle,
        },
      );

      const events = await collect(runtime.streamRun(runId));
      expect(events.at(-1)?.type).toBe("run.completed");

      expect(fixture.chatSessions.get(sessionId)).toBe("root-thread");
      expect(fixture.chatSessions.get(otherSessionId)).toBe(
        "forked-session-thread",
      );
      expect(fixture.agentRuns.get(runId)?.threadId).toBe("root-thread");

      const boundaries = await fixture.metadata.getOwnedTurnBoundaries(
        RUNTIME_TEST_ACTOR,
        { taskId: sessionId, runId },
      );
      expect(boundaries.pre?.threadId).toBe("root-thread");
      expect(boundaries.post?.threadId).toBe("root-thread");

      const forkedMessages = await store.readMessages("forked-session-thread");
      expect(forkedMessages.map((msg) => msg.content)).not.toContain(
        "不能写脏独立会话",
      );
      const rootMessages = await store.readMessages("root-thread");
      expect(rootMessages.map((msg) => msg.content)).toContain(
        "不能写脏独立会话",
      );
    } finally {
      await persistence.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
