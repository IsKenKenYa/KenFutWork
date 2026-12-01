import { randomUUID } from "node:crypto";
import { join } from "node:path";
import pg from "pg";
import { expect, it } from "vitest";
import { prepareHarnessTask } from "../../features/agent-runs/test-harness.js";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { createSnapshotReferenceCopy } from "../../features/computer-use/snapshot-references.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { png } from "../../providers/llm/test-http.js";
import { ContentStorage } from "../persistence/content-storage.js";
import {
  createFirstPartyContextBranchService,
  createFirstPartySessionBranchService,
} from "./branch-service.js";
import {
  decodeEngineReference,
  encodeEngineReference,
} from "./context-reference.js";
import { BranchLookupError, PgAgentEventStore } from "./event-store.js";

const user = (content: string) =>
  ({ type: "user_message", payload: { role: "user", content } }) as const;

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "真实 PostgreSQL：零正文分支、多个祖先边界、准备恢复、并发写入、已发布拒绝丢弃和独立截图别名",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const secondPool = new pg.Pool({ connectionString: db.connectionString });
    const lockPool = new pg.Pool({ connectionString: db.connectionString });
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toEqual([]);
      const { threadId, scope } = await prepareHarnessTask(db);
      const { instanceId } = db;
      const blob = createLocalFsBlobStore({
        rootDir: join(db.directory, "branch-blobs"),
        publicBaseUrl: "http://localhost",
        signingSecret: "branch-fixture",
      });
      const contentStore = new ContentStorage(pool, blob, lockPool);
      const eventStore = new PgAgentEventStore(
        pool,
        contentStore,
        instanceId,
        100,
      );
      const coldStore = new PgAgentEventStore(
        secondPool,
        new ContentStorage(secondPool, blob, lockPool),
        instanceId,
        100,
      );
      const bytes = Buffer.from(png, "base64");
      const snapshot = await contentStore.putObject(instanceId, bytes);
      await pool.query(
        "INSERT INTO langgraph.snapshot_references(instance_id,root_task_id,snapshot_id,object_sha256,mime_type,byte_length) VALUES ($1,$2,$3,decode($3,'hex'),'image/png',$4)",
        [instanceId, scope.taskId, snapshot, bytes.length],
      );
      const copy = createSnapshotReferenceCopy({
        persistence: db.persistence,
        blob,
        readContentStore: async () => contentStore,
      });
      const targetTaskId = randomUUID();
      const service = createFirstPartyContextBranchService({
        eventStore,
        async copySnapshots({ sourceTaskId, targetTaskId: target, source }) {
          expect(source.threadId).toBe(threadId);
          expect(target).toBe(targetTaskId);
          const publish = await copy({
            instanceId,
            sourceTaskId,
            targetTaskId: target,
            snapshotIds: [snapshot],
            maxBytes: bytes.length,
          });
          await db.persistence.transaction(async (tx) =>
            publish(tx.forInstance(instanceId)),
          );
          return [snapshot];
        },
      });
      const cold = createFirstPartyContextBranchService({
        eventStore: coldStore,
      });
      const first = await eventStore.append(
        threadId,
        user("historical bytes ".repeat(80)),
      );
      const firstReference = encodeEngineReference(
        await eventStore.captureReference(threadId),
      );
      const second = await eventStore.append(threadId, user("chosen end"));
      const secondReference = encodeEngineReference(
        await eventStore.captureReference(threadId),
      );
      await eventStore.append(threadId, user("not inherited"));
      const futureReference = encodeEngineReference(
        await eventStore.captureReference(threadId),
      );
      const count = async () =>
        (
          await pool.query<{ event_count: number; reference_count: number }>(
            `SELECT
      (SELECT count(*)::int FROM public.agent_session_events WHERE instance_id=$1) AS event_count,
      (SELECT count(*)::int FROM public.agent_event_content_refs WHERE instance_id=$1) AS reference_count`,
            [instanceId],
          )
        ).rows[0];
      const before = await count();
      expect(before).toEqual({ event_count: 3, reference_count: 1 });
      await expect(
        service.cloneHistory({
          sourceThreadId: threadId,
          targetThreadId: "invalid-boundary",
          reference: secondReference,
          boundaries: [{ id: "future", reference: futureReference }],
        }),
      ).rejects.toThrow("祖先链");
      expect(await cold.preparation("invalid-boundary")).toBeNull();
      const targetThreadId = "published-context";
      const fork = await service.cloneHistory({
        sourceThreadId: threadId,
        targetThreadId,
        reference: secondReference,
        boundaries: [
          { id: "empty", reference: null },
          { id: "first", reference: firstReference },
          { id: "second", reference: secondReference },
        ],
        snapshotScope: { sourceTaskId: scope.taskId, targetTaskId },
      });
      expect(await count()).toEqual(before);
      expect(fork).toEqual({
        reference: encodeEngineReference({
          threadId: targetThreadId,
          headEventId: second.id,
        }),
        boundaries: [
          { id: "empty", reference: null },
          {
            id: "first",
            reference: encodeEngineReference({
              threadId: targetThreadId,
              headEventId: first.id,
            }),
          },
          {
            id: "second",
            reference: encodeEngineReference({
              threadId: targetThreadId,
              headEventId: second.id,
            }),
          },
        ],
        snapshotIds: [snapshot],
      });
      const firstBoundary = fork.boundaries[1]?.reference;
      if (!firstBoundary) throw new Error("first boundary missing");
      expect(
        await coldStore.readMessages(
          targetThreadId,
          decodeEngineReference(firstBoundary),
        ),
      ).toEqual([first.payload]);
      expect(await coldStore.readMessages(targetThreadId)).toEqual([
        first.payload,
        second.payload,
      ]);
      const aliases = await pool.query(
        "SELECT root_task_id FROM langgraph.snapshot_references WHERE instance_id=$1 AND snapshot_id=$2 ORDER BY root_task_id",
        [instanceId, snapshot],
      );
      expect(aliases.rows.map((row) => row.root_task_id)).toEqual(
        [scope.taskId, targetTaskId].sort(),
      );
      expect(await cold.preparation(targetThreadId)).toEqual({
        targetThreadId,
        reference: fork.reference,
      });
      await pool.query(
        `INSERT INTO public.chat_sessions(id,instance_id,project_id,mode,created_by_client_id,thread_id)
      SELECT $3,instance_id,project_id,mode,created_by_client_id,$4 FROM public.chat_sessions WHERE instance_id=$1 AND thread_id=$2`,
        [instanceId, threadId, targetTaskId, targetThreadId],
      );
      await expect(
        cold.discard({ targetThreadId, reference: fork.reference }),
      ).rejects.toThrow("尚未发布");
      await cold.release({ targetThreadId, reference: fork.reference });
      expect(await service.preparation(targetThreadId)).toBeNull();
      await expect(
        service.discard({ targetThreadId, reference: fork.reference }),
      ).rejects.toThrow();
      await eventStore.append(targetThreadId, user("target only"));
      expect(
        (await coldStore.readMessages(targetThreadId)).at(-1)?.content,
      ).toBe("target only");
      expect((await coldStore.readMessages(threadId)).at(-1)?.content).toBe(
        "not inherited",
      );

      const target = "unpublished-context";
      const clone = () =>
        service.clone({
          sourceThreadId: threadId,
          targetThreadId: target,
          reference: firstReference,
        });
      const contenders = await Promise.allSettled([clone(), clone()]);
      expect(contenders.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      const lease = await cold.preparation(target);
      if (!lease) throw new Error("durable preparation missing");
      await expect(
        cold.discard({ ...lease, reference: null }),
      ).rejects.toThrow();
      await cold.discard(lease);
      expect(await cold.preparation(target)).toBeNull();
      await expect(clone()).rejects.toThrow();
      await expect(
        eventStore.append(target, user("late append")),
      ).rejects.toThrow("撤销");

      const used = "used-context";
      const usedReference = await service.clone({
        sourceThreadId: threadId,
        targetThreadId: used,
        reference: null,
      });
      expect(usedReference).toBeNull();
      expect(await cold.preparation(used)).toEqual({
        targetThreadId: used,
        reference: null,
      });
      await eventStore.append(used, user("continued before release"));
      await expect(
        cold.discard({ targetThreadId: used, reference: null }),
      ).rejects.toThrow("继续使用");
      await cold.release({ targetThreadId: used, reference: null });
      expect((await coldStore.readMessages(used)).at(-1)?.content).toBe(
        "continued before release",
      );
      await expect(
        cold.discard({ targetThreadId: used, reference: null }),
      ).rejects.toThrow();

      const racing = "racing-context";
      const racingReference = await service.clone({
        sourceThreadId: threadId,
        targetThreadId: racing,
        reference: null,
      });
      const race = await Promise.allSettled([
        cold.discard({ targetThreadId: racing, reference: racingReference }),
        eventStore.append(racing, user("racing")),
      ]);
      expect(race.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      if (race[1]?.status === "fulfilled")
        expect((await coldStore.readMessages(racing)).at(-1)?.content).toBe(
          "racing",
        );
      else await expect(coldStore.readMessages(racing)).rejects.toThrow("撤销");

      const snapshotFailure = createFirstPartyContextBranchService({
        eventStore,
        copySnapshots: async () => {
          throw new Error("alias creation failed");
        },
      });
      await expect(
        snapshotFailure.cloneHistory({
          sourceThreadId: threadId,
          targetThreadId: "alias-failed",
          reference: firstReference,
          boundaries: [],
          snapshotScope: {
            sourceTaskId: scope.taskId,
            targetTaskId: randomUUID(),
          },
        }),
      ).rejects.toThrow("alias creation failed");
      expect(await cold.preparation("alias-failed")).toBeNull();
      await expect(coldStore.readMessages("alias-failed")).rejects.toThrow(
        "撤销",
      );

      const routed = createFirstPartyContextBranchService({
        eventStoreFor: (id) => eventStore.forInstance(id),
        resolveDefaultInstanceId: () => instanceId,
      });
      const resource = {
        source: {
          id: "original-work",
          outputRef: "original-output",
          childSessionId: "original-child",
        },
        target: {
          id: "copied-work",
          outputRef: "copied-output",
          childSessionId: "copied-child",
        },
      };
      const call = await eventStore.append(threadId, {
        type: "assistant_message",
        payload: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "read",
              name: "TaskOutput",
              arguments: { task_id: resource.source.id },
            },
          ],
        },
      });
      await eventStore.append(threadId, {
        type: "tool_result",
        payload: {
          role: "toolResult",
          name: "Task",
          toolCallId: "read",
          content: JSON.stringify({
            taskId: resource.source.id,
            outputRef: resource.source.outputRef,
            childSessionId: resource.source.childSessionId,
            untouched: "x".repeat(200),
          }),
        },
      });
      await eventStore.append(threadId, {
        type: "compaction",
        payload: {
          messages: [
            {
              role: "user",
              summary: true,
              content: "摘要保留原始叙述 original-work",
            },
          ],
        },
      });
      const reference = encodeEngineReference(
        await eventStore.captureReference(threadId),
      );
      const rebound = await routed.cloneHistory({
        instanceId,
        sourceThreadId: threadId,
        targetThreadId: "rebound",
        reference,
        boundaries: [
          {
            id: "call",
            reference: encodeEngineReference({
              threadId,
              headEventId: call.id,
            }),
          },
        ],
        resourceBindings: [resource],
      });
      const reboundBoundary = rebound.boundaries[0]?.reference;
      if (!reboundBoundary) throw new Error("缺少复制边界。");
      expect(decodeEngineReference(reboundBoundary).headEventId).not.toBe(
        call.id,
      );
      expect(
        (await eventStore.readOriginalHistory("rebound", 0, Infinity)).map(
          (event) => event.payload,
        ),
      ).toEqual(
        expect.arrayContaining([
          {
            role: "assistant",
            content: [
              {
                type: "toolCall",
                id: "read",
                name: "TaskOutput",
                arguments: { task_id: resource.target.id },
              },
            ],
          },
          {
            role: "toolResult",
            name: "Task",
            toolCallId: "read",
            content: JSON.stringify({
              taskId: resource.target.id,
              outputRef: resource.target.outputRef,
              childSessionId: resource.target.childSessionId,
              untouched: "x".repeat(200),
            }),
          },
        ]),
      );
      expect(
        (await eventStore.readOriginalHistory(threadId, 0, Infinity)).map(
          (event) => event.payload,
        ),
      ).toEqual(expect.arrayContaining([call.payload]));
      const effective = await eventStore.readMessages("rebound");
      expect(effective[0]).toMatchObject({
        role: "user",
        summary: true,
        summaryResourceBindings: [resource],
        content: expect.stringContaining("copied-output"),
      });
      expect((await eventStore.readMessages(threadId))[0]).toEqual({
        role: "user",
        summary: true,
        content: "摘要保留原始叙述 original-work",
      });
      expect(await routed.preparation("rebound", randomUUID())).toBeNull();
      const reboundLease = await routed.preparation("rebound");
      expect(reboundLease).toEqual({
        targetThreadId: "rebound",
        instanceId,
        reference: rebound.reference,
      });
      if (!reboundLease) throw new Error("缺少复制租约。");
      await routed.discard(reboundLease);
      expect(await routed.preparation("rebound")).toBeNull();

      const child = "unpublished-child";
      await eventStore.cloneBranch({ threadId, headEventId: null }, child, {
        child: true,
      });
      await eventStore.append(child, user("private child history"));
      await eventStore.append(child, {
        type: "task_state",
        payload: {
          taskId: `task_${randomUUID()}`,
          name: "review",
          status: "completed",
          summary: "child response",
        },
      });
      expect(await coldStore.readMessages(child)).toEqual([
        user("private child history").payload,
      ]);
      expect(await coldStore.readOriginalHistory(child, 1, 1)).toEqual([
        expect.objectContaining({
          type: "task_state",
          threadId: child,
          payload: expect.objectContaining({ status: "completed" }),
        }),
      ]);
      await pool.query(
        "UPDATE public.code_ui_sessions SET deleted_at=now() WHERE instance_id=$1 AND id=$2",
        [instanceId, scope.taskId],
      );
      await expect(coldStore.readMessages(child)).rejects.toThrow("撤销");
      expect(
        (await coldStore.readMessages(targetThreadId)).at(-1)?.content,
      ).toBe("target only");
    } finally {
      await pool.end();
      await secondPool.end();
      await lockPool.end();
      await db.close();
    }
  },
  120_000,
);

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "真实 PostgreSQL：分支树读取、标签、切换活跃分支与跨树拒绝",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const lockPool = new pg.Pool({ connectionString: db.connectionString });
    try {
      const { threadId } = await prepareHarnessTask(db);
      const { instanceId } = db;
      const blob = createLocalFsBlobStore({
        rootDir: join(db.directory, "branch-tree-blobs"),
        publicBaseUrl: "http://localhost",
        signingSecret: "branch-tree-fixture",
      });
      const contentStore = new ContentStorage(pool, blob, lockPool);
      const store = new PgAgentEventStore(pool, contentStore, instanceId);
      const base = await store.appendBatch(threadId, [
        user("一"),
        user("二"),
        { type: "turn_end", payload: { reason: "done" } },
      ]);
      const forkAt = async (
        source: string,
        headEventId: string | null,
        target: string,
      ) => {
        await store.cloneBranch({ threadId: source, headEventId }, target, {
          preparation: true,
          boundaries: [],
        });
        await store.finishPreparation(
          { threadId: target, headEventId },
          "release",
        );
      };
      await forkAt(threadId, base[1]?.id ?? null, "b1");
      const branchOne = await store.append("b1", user("三"));
      await forkAt("b1", branchOne.id, "b2");
      await forkAt(threadId, base[2]?.id ?? null, "b3");
      // 准备中的分支与子代理分支不进树。
      await store.cloneBranch(
        { threadId, headEventId: base[0]?.id ?? null },
        "pending",
        { preparation: true, boundaries: [] },
      );
      await store.cloneBranch(
        { threadId, headEventId: base[0]?.id ?? null },
        "child",
        { child: true },
      );
      // 同实例的另一棵树：切换时不得跨树。
      await store.appendBatch("other-root", [user("另一棵树")]);

      const service = createFirstPartySessionBranchService({
        eventStoreFor: async () => store,
      });
      const tree = await service.listBranchTree(instanceId, "b2");
      expect(tree.rootBranchId).toBe(threadId);
      expect(tree.activeBranchId).toBe(threadId);
      expect(tree.branches.map((node) => node.branchId).sort()).toEqual(
        [threadId, "b1", "b2", "b3"].sort(),
      );
      const node = (id: string) => {
        const found = tree.branches.find((item) => item.branchId === id);
        if (!found) throw new Error(`分支节点缺失：${id}`);
        return found;
      };
      expect(node(threadId)).toMatchObject({
        parentBranchId: null,
        forkEventSeq: null,
        headSeq: 3,
        messageCount: 2,
        active: true,
      });
      expect(node("b1")).toMatchObject({
        parentBranchId: threadId,
        forkEventSeq: 2,
        headSeq: 1,
        messageCount: 3,
        active: false,
      });
      expect(node("b2")).toMatchObject({
        parentBranchId: "b1",
        forkEventSeq: 1,
        headSeq: 1,
        messageCount: 3,
      });
      expect(node("b3")).toMatchObject({
        parentBranchId: threadId,
        forkEventSeq: 3,
        headSeq: 3,
        messageCount: 2,
      });

      const renamed = await service.renameBranch(
        instanceId,
        "b1",
        "b1",
        "分支一",
      );
      expect(renamed.label).toBe("分支一");
      const switched = await service.switchActiveBranch(instanceId, "b2", "b2");
      expect(switched.activeBranchId).toBe("b2");
      expect(
        switched.branches.find((item) => item.branchId === "b2")?.active,
      ).toBe(true);
      const persisted = await service.listBranchTree(instanceId, threadId);
      expect(persisted.activeBranchId).toBe("b2");
      expect(
        persisted.branches.find((item) => item.branchId === "b1")?.label,
      ).toBe("分支一");

      await expect(
        service.switchActiveBranch(instanceId, threadId, "other-root"),
      ).rejects.toThrow(BranchLookupError);
      await expect(
        service.switchActiveBranch(instanceId, threadId, "missing"),
      ).rejects.toThrow(BranchLookupError);
      await expect(
        service.renameBranch(instanceId, threadId, "missing", "x"),
      ).rejects.toThrow(BranchLookupError);

      // 跨实例：同一数据库里的另一实例 ID 读不到这棵树。
      const otherStore = new PgAgentEventStore(
        pool,
        contentStore,
        randomUUID(),
      );
      const otherService = createFirstPartySessionBranchService({
        eventStoreFor: async () => otherStore,
      });
      const hidden = await otherService.listBranchTree(threadId, "b2");
      expect(hidden.branches).toEqual([]);
      await expect(
        otherService.switchActiveBranch(threadId, threadId, "b2"),
      ).rejects.toThrow(BranchLookupError);
      await expect(
        otherService.renameBranch(threadId, threadId, "b2", "偷改"),
      ).rejects.toThrow(BranchLookupError);
    } finally {
      await pool.end();
      await lockPool.end();
      await db.close();
    }
  },
  120_000,
);
