import { randomUUID } from "node:crypto";
import type { StreamEvent } from "@kenfutwork/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  decodeEngineReference,
  encodeEngineReference,
} from "../../agent/engine/context-reference.js";
import type {
  LlmCompletionResult,
  LlmRequest,
} from "../../providers/llm/types.js";
import type { createTaskWorkManager } from "../task-work/service.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import {
  BoundaryModel,
  createHarness,
  createHarnessPersistence,
} from "./test-harness.js";

class ToolHistoryModel extends BoundaryModel {
  async complete(request: LlmRequest): Promise<LlmCompletionResult> {
    this.requests.push([...request.messages]);
    const first = this.requests.length === 1;
    return {
      assistantMessage: {
        role: "assistant",
        content: first
          ? [
              { type: "text", text: "记录原轮待办" },
              {
                type: "toolCall",
                id: "original-todo-call",
                name: "write_todos",
                arguments: {
                  todos: [{ content: "保留原工具状态", status: "completed" }],
                },
              },
            ]
          : [{ type: "text", text: "完成" }],
      },
      stopReason: first ? "tool_calls" : "stop",
      usage: { inputTokens: 0, outputTokens: 0 },
      usageObserved: false,
    };
  }
}

type Harness = Awaited<ReturnType<typeof createHarness>>;

async function runInput(f: Harness, threadId: string, prompt: string) {
  const runId = randomUUID();
  await f.service.createAcceptedRun({
    runId,
    sessionId: f.scope.taskId,
    threadId,
  });
  f.runtime.createRun(
    {
      sessionId: f.scope.taskId,
      conversationId: f.scope.taskId,
      taskId: f.scope.taskId,
      projectId: f.scope.projectId,
      preset: "code",
      prompt,
    },
    {
      runId,
      threadId,
      scopeHandle: f.handle,
      actor: f.actor,
      inputIdentity: {
        clientId: "context-branch-client",
        sourceCommandId: runId,
      },
      inputOrigin: "userInput",
    },
  );
  const events: StreamEvent[] = [];
  for await (const event of f.runtime.streamRun(runId)) events.push(event);
  expect(events.at(-1)?.type).toBe("run.completed");
  return runId;
}

async function createBranchFixture() {
  const database = await createTaskWorkDatabase();
  const persistence = createHarnessPersistence(database);
  let work: ReturnType<typeof createTaskWorkManager> | undefined;
  const close = async () => {
    await work?.close("test cleanup");
    await persistence.dispose();
    await database.close();
  };
  try {
    const f = await createHarness(database, undefined, undefined, true, {
      agentPersistenceService: persistence,
    });
    work = f.work;
    await runInput(f, f.threadId, "保留的原输入");
    const editedRunId = await runInput(f, f.threadId, "待替换输入");
    const boundary = await f.metadata().getOwnedTurnBoundaries(f.actor, {
      taskId: f.scope.taskId,
      runId: editedRunId,
    });
    const context = boundary.pre?.context;
    if (context?.status !== "captured" || !context.reference)
      throw new Error("真实 owned pre 未捕获");
    const eventStore = await persistence.eventStoreFor(f.actor.instanceId);
    const source = await eventStore.readMessages(f.threadId);
    return {
      ...f,
      database,
      eventStore,
      source,
      reference: context.reference,
      close,
      assertSourceUnchanged: async () =>
        expect(await eventStore.readMessages(f.threadId)).toEqual(source),
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** 真实临时Postgres/native图；只有外部模型响应由确定性模型控制。 */
describe.skipIf(process.env.KENFUTWORK_HARNESS_TEST_PG !== "1")(
  "Harness原生上下文分支 integration",
  () => {
    it("owned pre分支保留完整工具关联、排除被编辑轮且不改源thread", async () => {
      const database = await createTaskWorkDatabase();
      const persistence = createHarnessPersistence(database);
      let work: ReturnType<typeof createTaskWorkManager> | undefined;
      try {
        const model = new ToolHistoryModel();
        const f = await createHarness(database, model, undefined, true, {
          agentPersistenceService: persistence,
        });
        const eventStore = await persistence.eventStoreFor(f.actor.instanceId);
        work = f.work;
        const run = (threadId: string, prompt: string) =>
          runInput(f, threadId, prompt);

        await run(f.threadId, "保留的原输入");
        const editedRunId = await run(f.threadId, "待替换输入");
        const boundary = await f.metadata().getOwnedTurnBoundaries(f.actor, {
          taskId: f.scope.taskId,
          runId: editedRunId,
        });
        const context = boundary.pre?.context;
        if (context?.status !== "captured" || !context.reference)
          throw new Error("真实owned pre上下文未捕获");
        const reference = context.reference;
        const targetThreadId = `branch-${randomUUID()}`;
        expect(f.runtime.canCloneContextBranches()).toBe(true);
        const branch = await f.runtime.cloneContextBranch({
          sourceThreadId: f.threadId,
          targetThreadId,
          reference,
        });
        expect(branch).toMatchObject({
          adapter: "kenfutwork-engine",
          key: expect.any(String),
        });
        expect(
          (await eventStore.readMessages(targetThreadId))
            .filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["保留的原输入"]);
        await f.runtime.releaseContextBranch({
          targetThreadId,
          reference: branch,
        });

        await run(targetThreadId, "分支后继续");
        const branchInput = model.requests.at(-1) ?? [];
        const originalCall = branchInput
          .filter((message) => message.role === "assistant")
          .flatMap((message) =>
            message.content.filter((part) => part.type === "toolCall"),
          )
          .find((call) => call.id === "original-todo-call");
        expect(originalCall).toMatchObject({
          id: "original-todo-call",
          name: "write_todos",
          arguments: {
            todos: [{ content: "保留原工具状态", status: "completed" }],
          },
        });
        expect(
          branchInput
            .filter((message) => message.role === "toolResult")
            .find((message) => message.toolCallId === "original-todo-call")
            ?.content,
        ).toContain("保留原工具状态");
        const branchHumans = branchInput
          .filter((message) => message.role === "user")
          .map((message) => message.content);
        expect(branchHumans).toEqual(["保留的原输入", "分支后继续"]);

        await run(f.threadId, "源分支继续");
        expect(
          model.requests
            .at(-1)
            ?.filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["保留的原输入", "待替换输入", "源分支继续"]);
        expect(
          (
            await f.metadata().getOwnedTurnBoundaries(f.actor, {
              taskId: f.scope.taskId,
              runId: editedRunId,
            })
          ).pre?.context,
        ).toEqual({ status: "captured", reference });
      } finally {
        await work?.close("test cleanup");
        await persistence.dispose();
        await database.close();
      }
    });
    describe("分支校验与发布生命周期", () => {
      let f: Awaited<ReturnType<typeof createBranchFixture>>;
      beforeAll(async () => {
        f = await createBranchFixture();
      });
      afterAll(async () => {
        await f?.close();
      });

      it("跨thread、缺失事件、adapter和无效引用及已占用thread均拒绝且保留原状态", async () => {
        const targetThreadId = `invalid-target-${randomUUID()}`;
        const clone = (reference = f.reference, sourceThreadId = f.threadId) =>
          f.runtime.cloneContextBranch({
            sourceThreadId,
            targetThreadId,
            reference,
          });
        await expect(
          clone({ adapter: "unsupported", key: "opaque" }),
        ).rejects.toThrow("不属于第一方引擎");
        await expect(
          clone(f.reference, `other-${randomUUID()}`),
        ).rejects.toThrow("不属于指定会话");
        const invalidReference = {
          ...f.reference,
          key: JSON.stringify({
            ...decodeEngineReference(f.reference),
            namespace: "child",
          }),
        };
        const missingEvent = encodeEngineReference({
          threadId: f.threadId,
          headEventId: randomUUID(),
        });
        if (!missingEvent) throw new Error("无效引用 fixture 未生成");
        await expect(clone(invalidReference)).rejects.toThrow();
        await expect(clone(missingEvent)).rejects.toThrow("分支引用无效");
        await expect(
          f.runtime.cloneContextBranch({
            sourceThreadId: f.threadId,
            targetThreadId: f.threadId,
            reference: f.reference,
          }),
        ).rejects.toThrow("分支引用无效");
        await f.eventStore.append(targetThreadId, {
          type: "user_message",
          payload: { role: "user", content: "已占用" },
        });
        const beforeTarget = await f.eventStore.readMessages(targetThreadId);
        await expect(clone()).rejects.toThrow();
        await expect(
          f.runtime.discardContextBranch({
            targetThreadId,
            reference: f.reference,
          }),
        ).rejects.toThrow();
        expect(await f.eventStore.readMessages(targetThreadId)).toEqual(
          beforeTarget,
        );
        await f.assertSourceUnchanged();
      });

      it("同target并发只创建一次，discard撤销未发布分支，release撤销删除权且null为空上下文", async () => {
        const targetThreadId = `lease-target-${randomUUID()}`;
        const clone = () =>
          f.runtime.cloneContextBranch({
            sourceThreadId: f.threadId,
            targetThreadId,
            reference: f.reference,
          });
        const outcomes = await Promise.allSettled([clone(), clone()]);
        expect(
          outcomes.filter((result) => result.status === "fulfilled"),
        ).toHaveLength(1);
        expect(
          outcomes.filter((result) => result.status === "rejected"),
        ).toHaveLength(1);
        const created = outcomes.find(
          (result) => result.status === "fulfilled",
        );
        if (created?.status !== "fulfilled" || !created.value)
          throw new Error("并发克隆未创建实际分支");
        const reference = created.value;
        await expect(
          f.runtime.discardContextBranch({
            targetThreadId,
            reference: f.reference,
          }),
        ).rejects.toThrow();
        const beforeDiscard = await f.eventStore.readMessages(targetThreadId);
        expect(
          beforeDiscard
            .filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["保留的原输入"]);
        await f.runtime.discardContextBranch({ targetThreadId, reference });
        await expect(f.eventStore.readMessages(targetThreadId)).rejects.toThrow(
          "撤销",
        );
        await expect(clone()).rejects.toThrow();
        await expect(
          f.eventStore.append(targetThreadId, {
            type: "user_message",
            payload: { role: "user", content: "late" },
          }),
        ).rejects.toThrow("撤销");
        const replacementThreadId = `replacement-${randomUUID()}`;
        const replacement = await f.runtime.cloneContextBranch({
          sourceThreadId: f.threadId,
          targetThreadId: replacementThreadId,
          reference: f.reference,
        });
        if (!replacement) throw new Error("丢弃后未创建实际分支");
        await f.runtime.releaseContextBranch({
          targetThreadId: replacementThreadId,
          reference: replacement,
        });
        await expect(
          f.runtime.discardContextBranch({
            targetThreadId: replacementThreadId,
            reference: replacement,
          }),
        ).rejects.toThrow();
        await expect(clone()).rejects.toThrow();

        const emptyThreadId = `empty-target-${randomUUID()}`;
        const empty = await f.runtime.cloneContextBranch({
          sourceThreadId: f.threadId,
          targetThreadId: emptyThreadId,
          reference: null,
        });
        expect(empty).toBe(null);
        expect(await f.eventStore.readMessages(emptyThreadId)).toEqual([]);
        await f.runtime.discardContextBranch({
          targetThreadId: emptyThreadId,
          reference: null,
        });
        await expect(
          f.runtime.cloneContextBranch({
            sourceThreadId: f.threadId,
            targetThreadId: emptyThreadId,
            reference: null,
          }),
        ).rejects.toThrow();
        const freshEmptyThreadId = `empty-target-${randomUUID()}`;
        expect(
          await f.runtime.cloneContextBranch({
            sourceThreadId: f.threadId,
            targetThreadId: freshEmptyThreadId,
            reference: null,
          }),
        ).toBeNull();
        await f.runtime.releaseContextBranch({
          targetThreadId: freshEmptyThreadId,
          reference: null,
        });
        await expect(
          f.runtime.discardContextBranch({
            targetThreadId: freshEmptyThreadId,
            reference: null,
          }),
        ).rejects.toThrow();
        await f.assertSourceUnchanged();
      });

      it("真实Postgres分支写入失败会清理私有目标，恢复后同target重试保留源上下文", async () => {
        const targetThreadId = `put-failure-${randomUUID()}`;
        const clone = () =>
          f.runtime.cloneContextBranch({
            sourceThreadId: f.threadId,
            targetThreadId,
            reference: f.reference,
          });
        // UUID由本测试生成；隔离集群的外部DB约束允许首个祖先提交，拒绝后续put。
        await f.database.persistence.execute(
          `alter table public.agent_session_branches add constraint context_branch_put_failure check (thread_id <> '${targetThreadId}')`,
        );
        try {
          await expect(clone()).rejects.toMatchObject({
            code: "23514",
            constraint: "context_branch_put_failure",
          });
        } finally {
          await f.database.persistence.execute(
            "alter table public.agent_session_branches drop constraint context_branch_put_failure",
          );
        }
        expect(await f.eventStore.readMessages(targetThreadId)).toEqual([]);
        await f.assertSourceUnchanged();
        const reference = await clone();
        if (!reference) throw new Error("数据库恢复后未创建实际分支");
        await f.runtime.releaseContextBranch({ targetThreadId, reference });
        await runInput(f, targetThreadId, "故障清理后继续");
        expect(
          f.model.requests
            .at(-1)
            ?.filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["保留的原输入", "故障清理后继续"]);
        await f.assertSourceUnchanged();
      });
    });
  },
);
