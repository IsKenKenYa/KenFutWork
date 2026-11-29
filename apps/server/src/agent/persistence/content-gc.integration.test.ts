import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { HumanMessage } from "@langchain/core/messages";
import { emptyCheckpoint, uuid6 } from "@langchain/langgraph-checkpoint";
import pg from "pg";
import { PNG } from "pngjs";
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
import { createNativeContextBranchService } from "../native-context-branch.js";
import { encodeNativeContextReference } from "../native-context-reference.js";
import {
  ContentCheckpointer,
  withContentScope,
} from "./content-checkpointer.js";
import { contentHash } from "./content-storage.js";
import { createSupabaseCheckpointer } from "./supabase-checkpointer.js";
import { createSupabaseStore } from "./supabase-store.js";

const enabled = process.env.RUN_CODE_UI_INTEGRATION === "1";
const options = {
  ...AGENT_GOVERNANCE_DEFAULTS,
  harnessGcBatchSize: 2,
  harnessOrphanGraceMs: 60_000,
};
const metadata = { source: "loop" as const, step: 1, parents: {} };

function conversationState(sessionId: string, workspacePath: string) {
  return createCodeUiConversation({
    sessionId,
    workspacePath,
    config: {
      provider: "fixture",
      model: "fixture",
      thought: "",
      followupMode: "queue",
    },
  }).exportState();
}

async function fixture() {
  const db = await createTaskWorkDatabase();
  const task = await prepareHarnessTask(db);
  await db.persistence
    .forInstance(db.instanceId)
    .execute(
      "UPDATE public.code_ui_sessions SET state=$2::jsonb WHERE instance_id=:instance AND id=$1",
      [
        task.scope.taskId,
        JSON.stringify(
          conversationState(task.scope.taskId, task.scope.rootDirectory),
        ),
      ],
    );
  const blobRoot = join(db.directory, "blobs");
  const blob = createLocalFsBlobStore({
    rootDir: blobRoot,
    publicBaseUrl: "http://localhost",
    signingSecret: "gc-test",
  });
  const pool = new pg.Pool({ connectionString: db.connectionString });
  const create = async () => {
    const current = await createSupabaseCheckpointer({
      connectionString: db.connectionString,
      content: {
        blob,
        resolveScope: async () => ({ instanceId: db.instanceId }),
        readThreshold: async () => options.harnessContentOffloadBytes,
      },
    });
    if (!(current instanceof ContentCheckpointer))
      throw new Error("内容持久化未装配。");
    return current;
  };
  const first = await create();
  const second = await create();
  const store = await createSupabaseStore({
    connectionString: db.connectionString,
  });
  const repository = createCodeUiRepository(db.persistence);
  const directory = join(
    blobRoot,
    HARNESS_CONTENT_BUCKET,
    db.instanceId,
    HARNESS_CONTENT_BUCKET,
  );
  const scopes = createExecutionScopes({
    repository: createScopeRepository(db.persistence),
    localInstance: db.localInstance,
  });
  const handle = await scopes.openTask(db.actor, task.scope.taskId);
  const scope = {
    instanceId: db.instanceId,
    rootTaskId: task.scope.taskId,
    scopeGeneration: handle.describe().generation,
    branchGeneration: handle.branchGeneration,
  };
  const drain = async () => {
    const total = { threads: 0, nodes: 0, events: 0, objects: 0, orphans: 0 };
    for (let batch = 0; batch < 100; batch++) {
      const result = await second.collectGarbage(db.instanceId, options);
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
    blob,
    pool,
    first,
    second,
    store,
    repository,
    directory,
    handle,
    scope,
    drain,
    async close() {
      await Promise.all([first.end(), second.end(), store.stop(), pool.end()]);
      await db.close();
    },
  };
}

async function nativeCounts(pool: pg.Pool, threadId: string) {
  return (
    await pool.query(
      `SELECT
    (SELECT count(*) FROM langgraph.checkpoints WHERE thread_id=$1) AS checkpoints,
    (SELECT count(*) FROM langgraph.checkpoint_blobs WHERE thread_id=$1) AS blobs,
    (SELECT count(*) FROM langgraph.checkpoint_writes WHERE thread_id=$1) AS writes,
    (SELECT count(*) FROM langgraph.checkpoint_storage_roots WHERE thread_id=$1) AS roots`,
      [threadId],
    )
  ).rows[0];
}

it.skipIf(!enabled)(
  "独占恢复点回收，分支与归档持有共享 PNG，迟到操作拒绝",
  async () => {
    const f = await fixture();
    try {
      expect(f.db.secondReplay).toHaveLength(0);
      const png = new PNG({ width: 128, height: 128 });
      png.data = randomBytes(png.width * png.height * 4);
      const bytes = PNG.sync.write(png);
      const data = bytes.toString("base64");
      const hash = contentHash(bytes);
      const image = new HumanMessage({
        id: "shared-image",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${data}` },
          },
        ],
      });
      const archive = createCuSnapshotArchive({
        blob: f.blob,
        persistence: f.db.persistence,
        contentStore: f.first.contentStore,
      });
      const original = {
        content: [{ type: "image" as const, mimeType: "image/png", data }],
        display: {
          kind: "cua",
          schemaVersion: 1,
          toolName: "screenshot",
          status: "success",
          media: [{ mimeType: "image/png", data }],
        },
      };
      const context = {
        actor: f.db.actor,
        scopeHandle: f.handle,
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
      const checkpoint = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { messages: [image] },
        channel_versions: { messages: 1 },
      };
      const initial = {
        configurable: { thread_id: f.task.threadId, checkpoint_ns: "" },
      };
      const config = await withContentScope(f.scope, () =>
        f.first.put(initial, checkpoint, metadata, checkpoint.channel_versions),
      );
      await withContentScope(f.scope, () =>
        f.first.putWrites(config, [["messages", image]], "write"),
      );
      const branch = createNativeContextBranchService({
        agentPersistenceService: {
          getPersistence: async () => ({
            checkpointer: f.first,
            store: f.store,
          }),
        },
      });
      const targetThreadId = `thread_${randomUUID()}`;
      const targetTaskId = randomUUID();
      const ref = encodeNativeContextReference(f.task.threadId, config);
      if (!ref) throw new Error("缺少分支源恢复点。");
      if (!branch.cloneHistory) throw new Error("原生历史分支未装配。");
      const cloned = await branch.cloneHistory({
        sourceThreadId: f.task.threadId,
        targetThreadId,
        reference: ref,
        boundaries: [],
      });
      const publish = await createSnapshotReferenceCopy({
        persistence: f.db.persistence,
        blob: f.blob,
        readContentStore: async () => f.first.contentStore,
      })({
        instanceId: f.db.instanceId,
        sourceTaskId: f.task.scope.taskId,
        targetTaskId,
        snapshotIds: [snapshotId],
        maxBytes: bytes.byteLength,
      });
      await f.db.persistence.transaction(async (tx) => {
        const sql = tx.forInstance(f.db.instanceId);
        await sql.execute(
          "INSERT INTO public.chat_sessions(id,instance_id,project_id,mode,thread_id) VALUES($1,:instance,$2,'code',$3)",
          [targetTaskId, f.task.scope.projectId, targetThreadId],
        );
        await sql.execute(
          `INSERT INTO public.code_ui_sessions(id,instance_id,project_id,chat_session_id,root_session_id,root_directory,additional_directories,sandbox_mode,scope_generation,branch_generation,state)
         SELECT $2,instance_id,project_id,$2,$2,root_directory,additional_directories,sandbox_mode,1,1,$3::jsonb FROM public.code_ui_sessions WHERE instance_id=:instance AND id=$1`,
          [
            f.task.scope.taskId,
            targetTaskId,
            JSON.stringify(
              conversationState(targetTaskId, f.task.scope.rootDirectory),
            ),
          ],
        );
        await publish(sql);
      });
      await branch.release({ targetThreadId, reference: cloned.reference });
      expect(await readdir(f.directory)).toEqual([hash]);
      await f.repository.beginCloseTask(f.db.instanceId, f.task.scope.taskId);
      await expect(
        withContentScope(f.scope, () => f.second.getTuple(config)),
      ).rejects.toThrow("失效");
      await expect(
        withContentScope(f.scope, () =>
          f.second.put(
            initial,
            checkpoint,
            metadata,
            checkpoint.channel_versions,
          ),
        ),
      ).rejects.toThrow("失效");
      await expect(
        withContentScope(f.scope, () =>
          f.second.putWrites(config, [["messages", image]], "late"),
        ),
      ).rejects.toThrow("失效");
      await expect(archive.project(original, context)).rejects.toThrow("失效");
      expect(
        await archive.read(
          f.db.actor,
          f.task.scope.taskId,
          snapshotId,
          bytes.byteLength,
        ),
      ).toBeUndefined();
      await f.repository.delete(f.db.instanceId, f.task.scope.taskId);
      await f.drain();
      expect(await nativeCounts(f.pool, f.task.threadId)).toEqual({
        checkpoints: "0",
        blobs: "0",
        writes: "0",
        roots: "0",
      });
      await expect(f.second.getTuple(config)).rejects.toThrow("撤销");
      await expect(
        f.second.putWrites(config, [["messages", image]], "late"),
      ).rejects.toThrow("撤销");
      const targetConfig = {
        configurable: { thread_id: targetThreadId, checkpoint_ns: "" },
      };
      const target = await f.second.getTuple(targetConfig);
      if (!target) throw new Error("分支恢复点缺失。");
      expect(target?.checkpoint.channel_values.messages).toEqual([image]);
      expect(
        await archive.read(
          f.db.actor,
          targetTaskId,
          snapshotId,
          bytes.byteLength,
        ),
      ).toEqual(bytes);
      expect(await readFile(join(f.directory, hash))).toEqual(bytes);
      const continued = {
        ...checkpoint,
        id: uuid6(0),
        channel_versions: { messages: 2 },
      };
      await f.second.put(
        target.config,
        continued,
        metadata,
        continued.channel_versions,
      );
      await f.repository.beginCloseTask(f.db.instanceId, targetTaskId);
      await f.repository.setListState(f.db.instanceId, targetTaskId, {
        archived: true,
      });
      await f.repository.failCloseTask(f.db.instanceId, targetTaskId);
      expect(await f.drain()).toEqual({
        threads: 0,
        nodes: 0,
        events: 0,
        objects: 0,
        orphans: 0,
      });
      expect((await f.second.getTuple(targetConfig))?.checkpoint.id).toBe(
        continued.id,
      );
      expect(
        await archive.read(
          f.db.actor,
          targetTaskId,
          snapshotId,
          bytes.byteLength,
        ),
      ).toEqual(bytes);
      await f.repository.delete(f.db.instanceId, targetTaskId);
      const collected = await f.drain();
      expect(collected.threads).toBe(1);
      expect(collected.objects).toBe(1);
      expect(await nativeCounts(f.pool, targetThreadId)).toEqual({
        checkpoints: "0",
        blobs: "0",
        writes: "0",
        roots: "0",
      });
      for (const table of [
        "value_nodes",
        "value_node_edges",
        "content_objects",
        "snapshot_references",
        "storage_cleanup_jobs",
      ])
        expect(
          (
            await f.pool.query(
              `SELECT count(*) FROM langgraph.${table} WHERE instance_id=$1`,
              [f.db.instanceId],
            )
          ).rows[0].count,
        ).toBe("0");
      expect(await readdir(f.directory)).toEqual([]);
      expect(await f.drain()).toEqual({
        threads: 0,
        nodes: 0,
        events: 0,
        objects: 0,
        orphans: 0,
      });
      console.log(
        JSON.stringify({ sharedPngBytes: bytes.byteLength, ...collected }),
      );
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
      const text = "a".repeat(options.harnessContentOffloadBytes + 1);
      const checkpoint = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { messages: [new HumanMessage(text)] },
        channel_versions: { messages: 1 },
      };
      const initial = {
        configurable: { thread_id: f.task.threadId, checkpoint_ns: "" },
      };
      let release!: () => void;
      let entered!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const writing = f.first.contentStore.withSharedLock(
        f.db.instanceId,
        async () => {
          entered();
          await barrier;
          return withContentScope(f.scope, () =>
            f.first.put(
              initial,
              checkpoint,
              metadata,
              checkpoint.channel_versions,
            ),
          );
        },
      );
      await started;
      const collecting = f.second.collectGarbage(f.db.instanceId, options);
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
      const config = await writing;
      await collecting;
      await f.drain();
      expect(
        (await f.second.getTuple(config))?.checkpoint.channel_values.messages,
      ).toEqual(checkpoint.channel_values.messages);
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
      const bytes = Buffer.from("interrupted cleanup");
      const hash = await f.first.contentStore.putObject(f.db.instanceId, bytes);
      await f.pool.query(
        `CREATE FUNCTION langgraph.test_fail_gc() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test cleanup interrupted'; END; $$`,
      );
      await f.pool.query(
        "CREATE TRIGGER test_fail_gc BEFORE DELETE ON langgraph.content_objects FOR EACH ROW EXECUTE FUNCTION langgraph.test_fail_gc()",
      );
      await expect(
        f.second.collectGarbage(f.db.instanceId, options),
      ).rejects.toThrow("test cleanup interrupted");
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
      expect(await f.drain()).toEqual({
        threads: 0,
        nodes: 0,
        events: 0,
        objects: 0,
        orphans: 0,
      });
      expect(
        (await f.second.getTuple(config))?.checkpoint.channel_values.messages,
      ).toEqual(checkpoint.channel_values.messages);
    } finally {
      await f.close();
    }
  },
  120_000,
);
