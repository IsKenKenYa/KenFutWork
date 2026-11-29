import { randomUUID } from "node:crypto";
import type { StreamEvent } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import { createFirstPartyContextBranchService } from "../../agent/engine/branch-service.js";
import { decodeEngineReference } from "../../agent/engine/context-reference.js";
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

class HistoryMapModel extends BoundaryModel {
  async complete(request: LlmRequest): Promise<LlmCompletionResult> {
    this.requests.push([...request.messages]);
    const first = this.requests.length === 1;
    return {
      assistantMessage: {
        role: "assistant",
        content: first
          ? [
              { type: "text", text: "保留真实工具关联" },
              {
                type: "toolCall",
                id: "history-map-todo-call",
                name: "write_todos",
                arguments: {
                  todos: [{ content: "映射后的独立待办", status: "completed" }],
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
        clientId: "context-history-map-client",
        sourceCommandId: runId,
      },
      inputOrigin: "userInput",
    },
  );
  const events: StreamEvent[] = [];
  for await (const event of f.runtime.streamRun(runId)) events.push(event);
  expect(events.at(-1)?.type).toBe("run.completed");
  return f.metadata().getOwnedTurnBoundaries(f.actor, {
    taskId: f.scope.taskId,
    runId,
  });
}

/** 真实PG、Harness、Delta和原工具；只控制外部模型响应，不解析产品opaque key。 */
describe.skipIf(process.env.KENFUTWORK_HARNESS_TEST_PG !== "1")(
  "原生上下文历史边界映射 integration",
  () => {
    it("一次克隆将全部可信边界归属子thread，源删除后仍能独立读并再次分叉", async () => {
      const database = await createTaskWorkDatabase();
      const persistence = createHarnessPersistence(database);
      const provider = createFirstPartyContextBranchService({
        eventStoreFor: (id) => persistence.eventStoreFor(id),
        resolveDefaultInstanceId: () => database.actor.instanceId,
      });
      let work: ReturnType<typeof createTaskWorkManager> | undefined;
      try {
        const model = new HistoryMapModel();
        const f = await createHarness(database, model, undefined, true, {
          agentPersistenceService: persistence,
          contextBranchProvider: provider,
        });
        work = f.work;
        const first = await runInput(f, f.threadId, "第一轮保留");
        const second = await runInput(f, f.threadId, "第二轮保留");
        await runInput(f, f.threadId, "后续轮不得泄漏");
        const firstPre = first.pre?.context;
        const firstPost = first.post?.context;
        const secondPre = second.pre?.context;
        const secondPost = second.post?.context;
        if (
          firstPre?.status !== "captured" ||
          firstPost?.status !== "captured" ||
          !firstPost.reference ||
          secondPre?.status !== "captured" ||
          !secondPre.reference ||
          secondPost?.status !== "captured" ||
          !secondPost.reference
        )
          throw new Error("真实Run边界与native历史未完整捕获");
        expect(firstPre.reference).toBe(null);
        const boundaries = [
          { id: "first/pre", reference: firstPre.reference },
          { id: "first/post", reference: firstPost.reference },
          { id: "second/pre", reference: secondPre.reference },
          { id: "second/post", reference: secondPost.reference },
        ];
        const targetThreadId = `mapped-child-${randomUUID()}`;
        if (!provider.cloneHistory)
          throw new Error("原生provider未提供上下文历史边界映射能力");
        const copied = await provider.cloneHistory({
          sourceThreadId: f.threadId,
          targetThreadId,
          reference: secondPost.reference,
          boundaries,
        });
        expect(copied.boundaries.map((boundary) => boundary.id)).toEqual([
          "first/pre",
          "first/post",
          "second/pre",
          "second/post",
        ]);
        expect(copied.boundaries[0]?.reference).toBe(null);
        expect(copied.boundaries[3]?.reference).toEqual(copied.reference);
        await provider.release({ targetThreadId, reference: copied.reference });
        const eventStore = await persistence.eventStoreFor(f.actor.instanceId);
        await eventStore.revokeThread(f.threadId);
        const read = async (
          reference: NonNullable<typeof copied.reference>,
        ) => {
          const { threadId, headEventId } = decodeEngineReference(reference);
          return eventStore.readMessages(threadId, { headEventId });
        };
        const readBoundary = async (index: number) => {
          const reference = copied.boundaries[index]?.reference;
          if (!reference) throw new Error("目标非空边界引用未返回");
          return read(reference);
        };
        const firstMessages = await readBoundary(1);
        expect(
          firstMessages
            .filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["第一轮保留"]);
        expect(
          firstMessages.find((message) => message.role === "toolResult")
            ?.content,
        ).toContain("映射后的独立待办");
        expect(await readBoundary(2)).toEqual(firstMessages);
        expect(
          (await readBoundary(3))
            .filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["第一轮保留", "第二轮保留"]);
        const grandchildThreadId = `mapped-grandchild-${randomUUID()}`;
        const grandchild = await provider.cloneHistory({
          sourceThreadId: targetThreadId,
          targetThreadId: grandchildThreadId,
          reference: copied.reference,
          boundaries: copied.boundaries,
        });
        await provider.release({
          targetThreadId: grandchildThreadId,
          reference: grandchild.reference,
        });
        await eventStore.revokeThread(targetThreadId);
        const grandchildFirstPost = grandchild.boundaries[1]?.reference;
        if (!grandchildFirstPost) throw new Error("孙thread历史边界未返回");
        expect(await read(grandchildFirstPost)).toEqual(firstMessages);
        await runInput(f, grandchildThreadId, "孙分支继续");
        const grandchildInput = model.requests.at(-1) ?? [];
        expect(
          grandchildInput
            .filter((message) => message.role === "user")
            .map((message) => message.content),
        ).toEqual(["第一轮保留", "第二轮保留", "孙分支继续"]);
        expect(
          grandchildInput
            .filter((message) => message.role === "assistant")
            .flatMap((message) =>
              message.content.filter((part) => part.type === "toolCall"),
            ),
        ).toContainEqual(
          expect.objectContaining({
            id: "history-map-todo-call",
            name: "write_todos",
            arguments: {
              todos: [{ content: "映射后的独立待办", status: "completed" }],
            },
          }),
        );
        expect(
          grandchildInput
            .filter((message) => message.role === "toolResult")
            .find((message) => message.toolCallId === "history-map-todo-call")
            ?.content,
        ).toContain("映射后的独立待办");
      } finally {
        await work?.close("test cleanup");
        await persistence.dispose();
        await database.close();
      }
    });
    it("越过leaf、跨thread或namespace、重复或空id及空leaf混非空边界均在写目标前拒绝，纠正后租约可重用", async () => {
      const database = await createTaskWorkDatabase();
      const persistence = createHarnessPersistence(database);
      const provider = createFirstPartyContextBranchService({
        eventStoreFor: (id) => persistence.eventStoreFor(id),
        resolveDefaultInstanceId: () => database.actor.instanceId,
      });
      let work: ReturnType<typeof createTaskWorkManager> | undefined;
      try {
        const f = await createHarness(database, undefined, undefined, true, {
          agentPersistenceService: persistence,
          contextBranchProvider: provider,
        });
        work = f.work;
        const first = (await runInput(f, f.threadId, "所选历史")).post?.context;
        const later = (await runInput(f, f.threadId, "所选leaf之后")).post
          ?.context;
        if (
          first?.status !== "captured" ||
          !first.reference ||
          later?.status !== "captured" ||
          !later.reference ||
          !provider.cloneHistory
        )
          throw new Error("实际历史边界或原生映射能力未装配");
        const eventStore = await persistence.eventStoreFor(f.actor.instanceId);
        const invalidNamespace = {
          ...first.reference,
          key: JSON.stringify({
            ...decodeEngineReference(first.reference),
            namespace: "foreign",
          }),
        };
        const foreignThreadId = `map-validation-foreign-${randomUUID()}`;
        const foreign = await provider.clone({
          sourceThreadId: f.threadId,
          targetThreadId: foreignThreadId,
          reference: first.reference,
        });
        if (!foreign || !invalidNamespace)
          throw new Error("真实跨thread与namespace引用未建立");
        await provider.release({
          targetThreadId: foreignThreadId,
          reference: foreign,
        });
        const targetThreadId = `map-validation-target-${randomUUID()}`;
        const input = {
          sourceThreadId: f.threadId,
          targetThreadId,
          reference: first.reference,
        };
        const invalid = [
          {
            boundaries: [{ id: "later/post", reference: later.reference }],
            reason: "祖先链",
          },
          {
            boundaries: [{ id: "foreign/post", reference: foreign }],
            reason: "不属于指定会话",
          },
          {
            boundaries: [{ id: "namespace/post", reference: invalidNamespace }],
            reason: "namespace",
          },
          {
            boundaries: [
              { id: "same-id", reference: null },
              { id: "same-id", reference: first.reference },
            ],
            reason: "为空或重复",
          },
          {
            boundaries: [{ id: "", reference: first.reference }],
            reason: "为空或重复",
          },
          {
            boundaries: [{ id: " \t ", reference: first.reference }],
            reason: "为空或重复",
          },
        ];
        for (const scenario of invalid) {
          await expect(
            provider.cloneHistory({
              ...input,
              boundaries: scenario.boundaries,
            }),
          ).rejects.toThrow(scenario.reason);
          expect(
            await eventStore.captureReference(targetThreadId),
          ).toMatchObject({ headEventId: null });
        }
        await expect(
          provider.cloneHistory({
            ...input,
            reference: null,
            boundaries: [{ id: "first/post", reference: first.reference }],
          }),
        ).rejects.toThrow("祖先链");
        expect(await eventStore.captureReference(targetThreadId)).toMatchObject(
          { headEventId: null },
        );
        const corrected = {
          ...input,
          boundaries: [
            { id: "first/pre", reference: null },
            { id: "first/post", reference: first.reference },
          ],
        };
        const copy = await provider.cloneHistory(corrected);
        expect(copy.boundaries[0]?.reference).toBe(null);
        expect(copy.boundaries[1]?.reference).toEqual(copy.reference);
        await provider.discard({ targetThreadId, reference: copy.reference });
        await expect(provider.cloneHistory(corrected)).rejects.toThrow();
        await expect(
          eventStore.append(targetThreadId, {
            type: "user_message",
            payload: { role: "user", content: "late" },
          }),
        ).rejects.toThrow("撤销");
        const replacementThreadId = `map-replacement-${randomUUID()}`;
        const replacement = await provider.cloneHistory({
          ...corrected,
          targetThreadId: replacementThreadId,
        });
        await provider.release({
          targetThreadId: replacementThreadId,
          reference: replacement.reference,
        });
        await expect(
          provider.discard({
            targetThreadId: replacementThreadId,
            reference: replacement.reference,
          }),
        ).rejects.toThrow("尚未发布");
        expect(
          await eventStore.captureReference(replacementThreadId),
        ).toMatchObject({ headEventId: expect.any(String) });
      } finally {
        await work?.close("test cleanup");
        await persistence.dispose();
        await database.close();
      }
    });
  },
);
