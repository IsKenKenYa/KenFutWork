import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import pg from "pg";
import { expect, it, vi } from "vitest";
import { prepareHarnessTask } from "../../features/agent-runs/test-harness.js";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { createCodeUiConversation } from "../../features/code-ui/conversation.js";
import { createCodeUiRepository } from "../../features/code-ui/repository.js";
import { createCuSnapshotArchive } from "../../features/computer-use/snapshot-archive.js";
import { createSnapshotReferenceCopy } from "../../features/computer-use/snapshot-references.js";
import { createScopeRepository } from "../../features/execution/scope-repository.js";
import { createExecutionScopes } from "../../features/execution/scope-service.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { png } from "../../providers/llm/test-http.js";
import { PgAgentEventStore } from "../engine/event-store.js";
import type { EngineMessage } from "../engine/types.js";
import { ContentStorage, contentHash } from "./content-storage.js";
import { createAgentPersistenceService } from "./index.js";

const enabled = process.env.RUN_CODE_UI_INTEGRATION === "1";
const options = {
  ...AGENT_GOVERNANCE_DEFAULTS,
  harnessGcBatchSize: 2,
  harnessOrphanGraceMs: 60_000,
};
const empty = { threads: 0, nodes: 0, events: 0, objects: 0, orphans: 0 };

async function fixture() {
  const db = await createTaskWorkDatabase();
  const task = await prepareHarnessTask(db);
  const pool = new pg.Pool({ connectionString: db.connectionString });
  const lockPool = new pg.Pool({ connectionString: db.connectionString });
  const rootDir = join(db.directory, "blobs");
  const blob = createLocalFsBlobStore({
    rootDir,
    publicBaseUrl: "http://localhost",
    signingSecret: "gc-test",
  });
  const content = new ContentStorage(pool, blob, lockPool);
  const first = new PgAgentEventStore(pool, content, db.instanceId, 1024);
  const persistence = createAgentPersistenceService(
    { databaseUrl: db.connectionString },
    { blob, readThreshold: async () => 1024 },
  );
  const second = await persistence.eventStoreFor(db.instanceId);
  const gc = persistence.gc;
  if (!gc) throw new Error("内容回收未装配。");
  const collect = () => gc.collect(db.instanceId, options);
  const drain = async () => {
    const total = { ...empty };
    for (let batch = 0; batch < 100; batch++) {
      const result = await collect();
      total.threads += result.threads;
      total.nodes += result.nodes;
      total.events += result.events;
      total.objects += result.objects;
      total.orphans += result.orphans;
      if (!Object.values(result).some(Boolean)) return total;
    }
    throw new Error("回收批次未收敛。");
  };
  return {
    db,
    task,
    pool,
    blob,
    content,
    first,
    second,
    collect,
    drain,
    directory: join(
      rootDir,
      HARNESS_CONTENT_BUCKET,
      db.instanceId,
      HARNESS_CONTENT_BUCKET,
    ),
    async close() {
      await Promise.all([pool.end(), lockPool.end(), persistence.dispose()]);
      await db.close();
    },
  };
}

async function seedLegacyCheckpoints(pool: pg.Pool, threadId: string) {
  await pool.query(
    "INSERT INTO langgraph.checkpoints(thread_id,checkpoint_id,checkpoint) VALUES($1,'legacy','{}'::jsonb)",
    [threadId],
  );
  await pool.query(
    "INSERT INTO langgraph.checkpoint_blobs(thread_id,channel,version,type,blob) VALUES($1,'messages','1','json',$2)",
    [threadId, Buffer.from("[]")],
  );
  await pool.query(
    "INSERT INTO langgraph.checkpoint_writes(thread_id,checkpoint_id,task_id,idx,channel,type,blob) VALUES($1,'legacy','legacy-task',0,'messages','json',$2)",
    [threadId, Buffer.from("[]")],
  );
}

async function legacyCounts(pool: pg.Pool, threadId: string) {
  return (
    await pool.query(
      `SELECT
        (SELECT count(*) FROM langgraph.checkpoints WHERE thread_id=$1) AS checkpoints,
        (SELECT count(*) FROM langgraph.checkpoint_blobs WHERE thread_id=$1) AS blobs,
        (SELECT count(*) FROM langgraph.checkpoint_writes WHERE thread_id=$1) AS writes`,
      [threadId],
    )
  ).rows[0];
}

const legacyPresent = { checkpoints: "1", blobs: "1", writes: "1" };
const legacyRemoved = { checkpoints: "0", blobs: "0", writes: "0" };

it.skipIf(!enabled)(
  "分支持有共享 PNG，归档及关闭保护历史，最终回收事件和历史 checkpoint",
  async () => {
    const f = await fixture();
    try {
      expect(f.db.secondReplay).toEqual([]);
      const bytes = Buffer.from(png, "base64");
      const hash = contentHash(bytes);
      const image: Extract<EngineMessage, { role: "user" }> = {
        role: "user",
        content: [{ type: "image", mimeType: "image/png", data: png }],
      };
      const event = { type: "user_message" as const, payload: image };
      await f.first.append(f.task.threadId, event);
      const reference = await f.first.captureReference(f.task.threadId);
      const branch = `thread_${randomUUID()}`;
      await f.first.cloneBranch(reference, branch);
      const scopes = createExecutionScopes({
        repository: createScopeRepository(f.db.persistence),
        localInstance: f.db.localInstance,
      });
      const handle = await scopes.openTask(f.db.actor, f.task.scope.taskId);
      const archive = createCuSnapshotArchive({
        blob: f.blob,
        persistence: f.db.persistence,
        contentStore: f.content,
      });
      const original = {
        content: [{ type: "image" as const, mimeType: "image/png", data: png }],
        display: {
          kind: "cua",
          schemaVersion: 1,
          toolName: "screenshot",
          status: "success",
          media: [{ mimeType: "image/png", data: png }],
        },
      };
      const context = {
        actor: f.db.actor,
        scopeHandle: handle,
        runId: "gc-run",
        toolCallId: "gc-shot",
      };
      await archive.project(original, context);
      const aliases = await f.pool.query<{ snapshot_id: string }>(
        "SELECT snapshot_id FROM langgraph.snapshot_references WHERE instance_id=$1 AND root_task_id=$2",
        [f.db.instanceId, f.task.scope.taskId],
      );
      const snapshotId = aliases.rows[0]?.snapshot_id;
      if (!snapshotId) throw new Error("截图别名未保存。");
      const targetTaskId = randomUUID();
      const publish = await createSnapshotReferenceCopy({
        persistence: f.db.persistence,
        blob: f.blob,
        readContentStore: async () => f.content,
      })({
        instanceId: f.db.instanceId,
        sourceTaskId: f.task.scope.taskId,
        targetTaskId,
        snapshotIds: [snapshotId],
        maxBytes: bytes.length,
      });
      const state = createCodeUiConversation({
        sessionId: targetTaskId,
        workspacePath: f.task.scope.rootDirectory,
        config: {
          provider: "fixture",
          model: "fixture",
          thought: "",
          followupMode: "queue",
        },
      }).exportState();
      await f.db.persistence.transaction(async (tx) => {
        const sql = tx.forInstance(f.db.instanceId);
        await sql.execute(
          "INSERT INTO public.chat_sessions(id,instance_id,project_id,mode,created_by_client_id,thread_id) VALUES($1,:instance,$2,'code',$3,$4)",
          [
            targetTaskId,
            f.task.scope.projectId,
            f.db.actor.accessClientId,
            branch,
          ],
        );
        await sql.execute(
          `INSERT INTO public.code_ui_sessions(id,instance_id,project_id,chat_session_id,root_session_id,root_directory,additional_directories,sandbox_mode,scope_generation,branch_generation,state)
         SELECT $2,instance_id,project_id,$2,$2,root_directory,additional_directories,sandbox_mode,1,1,$3::jsonb FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1`,
          [f.task.scope.taskId, targetTaskId, JSON.stringify(state)],
        );
        await publish(sql);
      });
      const repository = createCodeUiRepository(f.db.persistence);
      for (const threadId of [f.task.threadId, branch]) {
        await seedLegacyCheckpoints(f.pool, threadId);
        expect(await legacyCounts(f.pool, threadId)).toEqual(legacyPresent);
      }
      expect(await readdir(f.directory)).toEqual([hash]);
      await repository.delete(f.db.instanceId, f.task.scope.taskId);
      await expect(f.second.append(f.task.threadId, event)).rejects.toThrow(
        "撤销",
      );
      await expect(archive.project(original, context)).rejects.toThrow("失效");
      expect((await f.drain()).threads).toBe(1);
      expect(await legacyCounts(f.pool, f.task.threadId)).toEqual(
        legacyRemoved,
      );
      expect(await legacyCounts(f.pool, branch)).toEqual(legacyPresent);
      expect(await f.second.readMessages(branch)).toEqual([image]);
      expect(
        await archive.read(f.db.actor, targetTaskId, snapshotId, bytes.length),
      ).toEqual(bytes);
      expect(
        await archive.read(
          f.db.actor,
          f.task.scope.taskId,
          snapshotId,
          bytes.length,
        ),
      ).toBeUndefined();
      expect(await readFile(join(f.directory, hash))).toEqual(bytes);
      await f.second.append(branch, event);
      const expectProtected = async (executionState: string) => {
        expect(
          (
            await f.pool.query(
              "SELECT archived,execution_state FROM public.code_ui_sessions WHERE instance_id=$1 AND id=$2 AND deleted_at IS NULL",
              [f.db.instanceId, targetTaskId],
            )
          ).rows[0],
        ).toEqual({ archived: true, execution_state: executionState });
        expect(await f.drain()).toEqual(empty);
        expect(await f.second.readMessages(branch)).toEqual([image, image]);
        expect(await legacyCounts(f.pool, branch)).toEqual(legacyPresent);
        expect(
          (
            await f.pool.query(
              "SELECT encode(object_sha256,'hex') AS hash FROM langgraph.snapshot_references WHERE instance_id=$1 AND root_task_id=$2 AND snapshot_id=$3",
              [f.db.instanceId, targetTaskId, snapshotId],
            )
          ).rows,
        ).toEqual([{ hash }]);
        expect(await readFile(join(f.directory, hash))).toEqual(bytes);
      };
      await repository.setListState(f.db.instanceId, targetTaskId, {
        archived: true,
      });
      await expectProtected("ready");
      expect(
        await archive.read(f.db.actor, targetTaskId, snapshotId, bytes.length),
      ).toEqual(bytes);
      const generation = await repository.beginCloseTask(
        f.db.instanceId,
        targetTaskId,
      );
      await expectProtected("revoking");
      // 关闭中禁止截图读取，但其引用和字节均须保留。
      expect(
        await archive.read(f.db.actor, targetTaskId, snapshotId, bytes.length),
      ).toBeUndefined();
      await repository.failCloseTask(f.db.instanceId, targetTaskId, generation);
      await expectProtected("failed");
      expect(
        await archive.read(f.db.actor, targetTaskId, snapshotId, bytes.length),
      ).toEqual(bytes);
      await repository.delete(f.db.instanceId, targetTaskId);
      const collected = await f.drain();
      expect(collected.threads).toBe(1);
      expect(collected.events).toBe(2);
      expect(collected.objects).toBe(1);
      expect(await legacyCounts(f.pool, branch)).toEqual(legacyRemoved);
      expect(await readdir(f.directory)).toEqual([]);
      expect(
        await archive.read(f.db.actor, targetTaskId, snapshotId, bytes.length),
      ).toBeUndefined();
      expect(await f.drain()).toEqual(empty);
      await expect(f.second.append(branch, event)).rejects.toThrow("撤销");
      await expect(f.second.cloneBranch(reference, "late")).rejects.toThrow(
        "撤销",
      );
      // 迟到 append 在归属校验前写入的无引用对象也必须能被 GC 清理。
      expect((await f.drain()).objects).toBe(1);
      expect(await readdir(f.directory)).toEqual([]);
      expect(await f.drain()).toEqual(empty);
    } finally {
      await f.close();
    }
  },
  120_000,
);

it.skipIf(!enabled)(
  "独立连接池回收锁、孤儿等待时间及文件先删除后数据库失败的续跑",
  async () => {
    const f = await fixture();
    try {
      const message: Extract<EngineMessage, { role: "user" }> = {
        role: "user",
        content: "a".repeat(2048),
      };
      let release!: () => void;
      let entered!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const writing = f.content.withSharedLock(f.db.instanceId, async () => {
        entered();
        await barrier;
        await f.first.append(f.task.threadId, {
          type: "user_message",
          payload: message,
        });
      });
      await started;
      const collecting = f.collect();
      try {
        await vi.waitFor(async () =>
          expect(
            Number(
              (
                await f.pool.query(
                  "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND NOT granted",
                )
              ).rows[0].count,
            ),
          ).toBeGreaterThan(0),
        );
      } finally {
        release();
      }
      await writing;
      await collecting;
      await f.drain();
      expect(await f.second.readMessages(f.task.threadId)).toEqual([message]);
      const orphan = "f".repeat(64);
      const pending = `.${randomUUID()}.pending`;
      const fresh = `.${randomUUID()}.pending`;
      await mkdir(f.directory, { recursive: true });
      for (const name of [orphan, pending, fresh])
        await writeFile(join(f.directory, name), "temporary");
      const old = new Date(Date.now() - options.harnessOrphanGraceMs - 1_000);
      for (const name of [orphan, pending])
        await utimes(join(f.directory, name), old, old);
      expect((await f.drain()).orphans).toBe(2);
      expect(await readFile(join(f.directory, fresh), "utf8")).toBe(
        "temporary",
      );
      const hash = await f.content.putObject(
        f.db.instanceId,
        Buffer.from("interrupted cleanup"),
      );
      await f.pool.query(
        "CREATE FUNCTION langgraph.test_fail_gc() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test cleanup interrupted'; END; $$",
      );
      await f.pool.query(
        "CREATE TRIGGER test_fail_gc BEFORE DELETE ON langgraph.content_objects FOR EACH ROW EXECUTE FUNCTION langgraph.test_fail_gc()",
      );
      await expect(f.collect()).rejects.toThrow("test cleanup interrupted");
      await expect(readFile(join(f.directory, hash))).rejects.toMatchObject({
        code: "ENOENT",
      });
      expect(
        (
          await f.pool.query(
            "SELECT deleting_at IS NOT NULL AS marked FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=decode($2,'hex')",
            [f.db.instanceId, hash],
          )
        ).rows[0],
      ).toEqual({ marked: true });
      await f.pool.query(
        "DROP TRIGGER test_fail_gc ON langgraph.content_objects",
      );
      expect((await f.drain()).objects).toBe(1);
      expect(
        (
          await f.pool.query(
            "SELECT count(*) FROM langgraph.storage_cleanup_jobs WHERE instance_id=$1",
            [f.db.instanceId],
          )
        ).rows[0].count,
      ).toBe("0");
      expect(await f.drain()).toEqual(empty);
      expect(await f.second.readMessages(f.task.threadId)).toEqual([message]);
    } finally {
      await f.close();
    }
  },
  120_000,
);
