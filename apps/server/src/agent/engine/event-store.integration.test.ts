import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import pg from "pg";
import { expect, it } from "vitest";
import { prepareHarnessTask } from "../../features/agent-runs/test-harness.js";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { png } from "../../providers/llm/test-http.js";
import { ContentGc } from "../persistence/content-gc.js";
import { ContentStorage, contentHash } from "../persistence/content-storage.js";
import { type EngineEventInput, PgAgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import {
  associateFullState,
  createObservationPlugin,
} from "./plugins/observation.js";
import { modelFixture, reply } from "./test-llm.js";
import type { EngineMessage, EngineStreamEvent } from "./types.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "真实 PG 重放、仅追加/并发排序、对象去重、零正文分支、回滚演进、原文分页、Task 撤销与 GC",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString, max: 1 });
    const lockPool = new pg.Pool({ connectionString: db.connectionString });
    const restartPool = new pg.Pool({ connectionString: db.connectionString });
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toEqual([]);
      const { instanceId } = db;
      const { threadId, scope } = await prepareHarnessTask(db);
      const blob = createLocalFsBlobStore({
        rootDir: join(db.directory, "engine-blobs"),
        publicBaseUrl: "http://localhost",
        signingSecret: "engine-fixture",
      });
      const contentStore = new ContentStorage(pool, blob, lockPool);
      expect(
        () =>
          new PgAgentEventStore(
            pool,
            new ContentStorage(pool, blob),
            instanceId,
          ),
      ).toThrow("lockPool");
      expect(
        () =>
          new PgAgentEventStore(
            pool,
            new ContentStorage(pool, blob, pool),
            instanceId,
          ),
      ).toThrow("lockPool");
      const store = new PgAgentEventStore(pool, contentStore, instanceId, 1024);
      const image: EngineMessage = {
        role: "user",
        content: [{ type: "image", mimeType: "image/png", data: png }],
      };
      const raw = "原始正文".repeat(1000);
      const original: EngineMessage = {
        role: "toolResult",
        toolCallId: "a",
        name: "read",
        content: raw,
      };
      const first = await store.append(threadId, {
        type: "user_message",
        payload: image,
      });
      await store.append(threadId, {
        type: "assistant_message",
        payload: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "read",
              id: "a",
              arguments: {
                z: 1,
                a: 2,
                nested: { type: "image", data: "not-image-data" },
              },
            },
          ],
        },
      });
      await store.append(threadId, { type: "tool_result", payload: original });
      const reference = await store.captureReference(threadId);
      const projected: EngineMessage = { ...original, content: "修剪后的结果" };
      await store.append(threadId, {
        type: "prune",
        payload: { replacements: [{ index: 2, message: projected }] },
      });
      await store.append(threadId, { type: "user_message", payload: image });
      const count = async (
        table:
          | "agent_session_events"
          | "agent_event_content_refs"
          | "agent_session_branches",
      ) =>
        Number(
          (
            await pool.query<{ count: string }>(
              `SELECT count(*) FROM public.${table} WHERE instance_id=$1`,
              [instanceId],
            )
          ).rows[0]?.count,
        );
      const eventCount = await count("agent_session_events"),
        refCount = await count("agent_event_content_refs");
      const branch = "test-branch";
      await store.cloneBranch(reference, branch);
      expect(await count("agent_session_events")).toBe(eventCount);
      expect(await count("agent_event_content_refs")).toBe(refCount);
      expect(await store.captureReference(branch)).toEqual({
        threadId: branch,
        headEventId: reference.headEventId,
      });
      const branchEvent = await store.append(branch, {
        type: "user_message",
        payload: image,
      });
      expect(branchEvent.parentEventId).toBe(reference.headEventId);
      expect(branchEvent.seq).toBe(1);
      const pngHash = contentHash(Buffer.from(png, "base64")),
        rawHash = contentHash(Buffer.from(raw));
      const hashes = async () =>
        (
          await pool.query<{ hash: string }>(
            "SELECT encode(sha256,'hex') AS hash FROM langgraph.content_objects WHERE instance_id=$1 ORDER BY hash",
            [instanceId],
          )
        ).rows.map((row) => row.hash);
      expect(await hashes()).toEqual([pngHash, rawHash].sort());
      const pngRefCount = await pool.query<{ count: string }>(
        "SELECT count(*) FROM public.agent_event_content_refs WHERE instance_id=$1 AND object_sha256=decode($2,'hex')",
        [instanceId, pngHash],
      );
      expect(Number(pngRefCount.rows[0]?.count)).toBe(3);
      const stored = await pool.query<{ payload: unknown }>(
        "SELECT payload FROM public.agent_session_events WHERE id=$1",
        [first.id],
      );
      expect(JSON.stringify(stored.rows[0]?.payload)).not.toContain(png);
      expect(stored.rows[0]?.payload).toMatchObject({
        content: [
          { data: { version: 1, sha256: pngHash, encoding: "base64" } },
        ],
      });
      const restarted = new PgAgentEventStore(
        restartPool,
        new ContentStorage(restartPool, blob, lockPool),
        instanceId,
        1024,
      );
      expect(
        (await restarted.readOriginalHistory(threadId, 2, 1))[0]?.payload,
      ).toEqual(original);
      expect(await restarted.readMessages(threadId)).toEqual([
        image,
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              name: "read",
              id: "a",
              arguments: {
                a: 2,
                z: 1,
                nested: { type: "image", data: "not-image-data" },
              },
            },
          ],
        },
        projected,
        image,
      ]);
      expect((await restarted.readMessages(branch))[2]).toEqual(original);
      const appended = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          restarted.append(branch, {
            type: "system_note",
            payload: { role: "user", content: `branch-${i}` },
          }),
        ),
      );
      expect(appended.map((event) => event.seq).sort((a, b) => a - b)).toEqual([
        2, 3, 4, 5, 6, 7,
      ]);
      const { headEventId } = await restarted.captureReference(branch);
      const note = {
        type: "system_note",
        payload: { role: "user", content: "concurrent" },
      } as const;
      const competing = await Promise.allSettled([
        store.appendBatch(branch, [note, note], headEventId),
        restarted.append(branch, note, headEventId),
      ]);
      expect(
        competing.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      expect(
        competing.filter((result) => result.status === "rejected"),
      ).toEqual([
        expect.objectContaining({
          reason: expect.objectContaining({
            message: expect.stringContaining("事件头已变化"),
          }),
        }),
      ]);
      const beforeFailedBatch = await restarted.captureReference(branch);
      const beforeFailedCount = await count("agent_session_events");
      await expect(
        store.appendBatch(
          branch,
          [note, { ...note, type: "invalid" } as unknown as EngineEventInput],
          beforeFailedBatch.headEventId,
        ),
      ).rejects.toThrow();
      expect(await restarted.captureReference(branch)).toEqual(
        beforeFailedBatch,
      );
      expect(await count("agent_session_events")).toBe(beforeFailedCount);
      const branchHistory = await restarted.readOriginalHistory(branch, 0, 100);
      for (let i = 1; i < branchHistory.length; i++)
        expect(branchHistory[i]?.parentEventId).toBe(branchHistory[i - 1]?.id);
      expect(
        (await restarted.readMessages(threadId)).some((message) =>
          JSON.stringify(message).includes("branch-"),
        ),
      ).toBe(false);
      // 完整诊断对象使用真实请求行，关联与 GC 检查处于相同共享锁边界。
      const requestId = randomUUID();
      await pool.query(
        `INSERT INTO public.context_model_requests(id,instance_id,task_id,run_id,started_at,input_text,input_fingerprint,input_characters,message_count) VALUES ($1,$2,$3,$4,now(),'{}','fixture',2,1)`,
        [requestId, instanceId, scope.taskId, randomUUID()],
      );
      const model = await modelFixture((_, res) => reply(res));
      const events: EngineStreamEvent[] = [];
      await runEngineTurn({
        threadId,
        instanceId,
        llm: model.llm,
        eventStore: restarted,
        systemPrompt: "static",
        plugins: [
          createObservationPlugin({
            harnessCaptureFullState: true,
            contentStore,
            associateFullState: (hash) =>
              associateFullState(pool, instanceId, requestId, hash),
          }),
        ],
        emit: (event) => events.push(event),
      });
      const association = await pool.query<{ hash: string }>(
        "SELECT encode(full_state_sha256,'hex') AS hash FROM public.context_model_requests WHERE id=$1",
        [requestId],
      );
      const fullHash = association.rows[0]?.hash as string;
      expect(fullHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "observation",
          fullStateSha256: fullHash,
        }),
      );
      expect(
        JSON.parse(
          Buffer.from(
            await contentStore.getObject(instanceId, fullHash),
          ).toString(),
        ),
      ).toMatchObject({
        rawRequest: model.hits[0]?.body,
        rawResponse: expect.any(Array),
      });
      const gc = new ContentGc({
        pool,
        lockPool,
        blob,
        deleteThread: async () => {},
      });
      const gcOptions = {
        ...AGENT_GOVERNANCE_DEFAULTS,
        harnessGcBatchSize: 256,
      };
      expect((await gc.collect(instanceId, gcOptions)).objects).toBe(0);
      expect(await hashes()).toEqual([pngHash, rawHash, fullHash].sort());
      await pool.query(
        "UPDATE public.code_ui_sessions SET deleted_at=now() WHERE instance_id=$1 AND id=$2",
        [instanceId, scope.taskId],
      );
      await expect(
        restarted.append(threadId, { type: "user_message", payload: image }),
      ).rejects.toThrow("撤销");
      await gc.collect(instanceId, gcOptions);
      expect(await hashes()).toEqual([pngHash, rawHash].sort());
      expect((await restarted.readMessages(branch))[2]).toEqual(original);
      await restarted.revokeThread(branch);
      const remaining = await count("agent_session_events");
      let collectedEvents = 0;
      // 只剩事件的批次也必须持续回收，直到所有计数为零。
      for (let batch = 0; batch <= remaining + 3; batch++) {
        const result = await gc.collect(instanceId, {
          ...gcOptions,
          harnessGcBatchSize: 1,
        });
        collectedEvents += result.events;
        if (!Object.values(result).some(Boolean)) break;
      }
      expect(collectedEvents).toBe(remaining);
      expect(await hashes()).toEqual([]);
      for (const hash of [pngHash, rawHash, fullHash])
        await expect(
          access(
            join(
              db.directory,
              "engine-blobs",
              HARNESS_CONTENT_BUCKET,
              instanceId,
              HARNESS_CONTENT_BUCKET,
              hash,
            ),
          ),
        ).rejects.toMatchObject({ code: "ENOENT" });
      expect(await count("agent_event_content_refs")).toBe(0);
      expect(await count("agent_session_events")).toBe(0);
      await expect(restarted.cloneBranch(reference, "late")).rejects.toThrow(
        "撤销",
      );
    } finally {
      await pool.end();
      await restartPool.end();
      await lockPool.end();
      await db.close();
    }
  },
  120_000,
);
