import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import {
  type CheckpointMetadata,
  emptyCheckpoint,
  uuid6,
} from "@langchain/langgraph-checkpoint";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { createCuSnapshotArchive } from "../../features/computer-use/snapshot-archive.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { ContentCheckpointer } from "./content-checkpointer.js";
import { contentHash } from "./content-storage.js";
import { HarnessStorageMigration } from "./harness-storage-migration.js";

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "隔离 PostgreSQL 旧会话转换、中断续跑、截图别名及真实物理回收",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const lockPool = new pg.Pool({ connectionString: db.connectionString });
    const root = join(db.directory, "blobs");
    await mkdir(root);
    const blob = createLocalFsBlobStore({
      rootDir: root,
      publicBaseUrl: "http://localhost",
      signingSecret: "phase5-test",
    });
    const raw = new PostgresSaver(pool, undefined, { schema: "langgraph" });
    const migration = new HarnessStorageMigration(pool, lockPool, root);
    const checkpointer = new ContentCheckpointer({
      pool,
      lockPool,
      blob,
      resolveScope: async () => ({ instanceId: db.instanceId }),
      readThreshold: async () => 65_536,
    });
    const thread = "legacy-thread";
    const unknown = "unknown-thread";
    const taskId = db.context.scope.taskId;
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toHaveLength(0);
      const chatId = taskId;
      await pool.query(
        "INSERT INTO public.chat_sessions(id,instance_id,project_id,mode,thread_id) VALUES($1,$2,$3,'code',$4)",
        [chatId, db.instanceId, db.context.scope.projectId, thread],
      );
      await pool.query(
        "UPDATE public.code_ui_sessions SET chat_session_id=$1 WHERE id=$2",
        [chatId, taskId],
      );
      const png = new PNG({ width: 256, height: 256 });
      png.data = randomBytes(png.width * png.height * 4);
      const bytes = PNG.sync.write(png, { deflateLevel: 0 });
      const data = bytes.toString("base64");
      const image = new HumanMessage({
        id: "image",
        content: [
          {
            type: "image_url",
            image_url: { url: `data:image/png;base64,${data}` },
          },
        ],
      });
      const write = new ToolMessage({
        id: "tool",
        tool_call_id: "image-call",
        content: [
          {
            type: "image",
            source_type: "base64",
            mime_type: "image/png",
            data,
          },
        ],
      });
      const configs = [];
      const metadata: CheckpointMetadata = {
        source: "loop",
        step: 1,
        parents: {},
      };
      for (const ns of ["", "sub"]) {
        let parent = {
          configurable: {
            thread_id: thread,
            checkpoint_ns: ns,
            checkpoint_id: undefined as string | undefined,
          },
        };
        const messages = [image];
        for (let index = 1; index <= 16; index++) {
          messages.push(
            new HumanMessage({
              id: `${ns}-${index}`,
              content: `turn ${index}`,
            }),
          );
          const checkpoint = {
            ...emptyCheckpoint(),
            id: uuid6(0),
            channel_values: { messages: [...messages] },
            channel_versions: { messages: index },
          };
          const config = await raw.put(
            parent,
            checkpoint,
            { ...metadata, step: index },
            checkpoint.channel_versions,
          );
          await raw.putWrites(
            config,
            [
              ["messages", write],
              ["result", { index, bytes: new Uint8Array([1, 2, 3]) }],
            ],
            `task-${index}`,
          );
          configs.push(config);
          parent = {
            configurable: {
              thread_id: thread,
              checkpoint_ns: ns,
              checkpoint_id: checkpoint.id,
            },
          };
        }
      }
      const unknownCheckpoint = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { value: "keep unknown" },
        channel_versions: { value: 1 },
      };
      const unknownConfig = await raw.put(
        { configurable: { thread_id: unknown, checkpoint_ns: "" } },
        unknownCheckpoint,
        metadata,
        unknownCheckpoint.channel_versions,
      );
      const unknownBaseline = await raw.getTuple(unknownConfig);
      const baseline = [];
      for (const config of configs) baseline.push(await raw.getTuple(config));
      const alias = contentHash(Buffer.from("old snapshot alias"));
      const snapshotPath = `${db.instanceId}/${taskId}/${alias}.png`;
      await blob.bucket("computer-use-snapshots").upload(snapshotPath, bytes);
      const inspected = await migration.inspect();
      const cli = await promisify(execFile)(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("../../migrate.ts", import.meta.url)),
          "harness-storage",
          "inspect",
          "--blob-dir",
          root,
        ],
        {
          env: {
            ...process.env,
            KENFUTWORK_DATABASE_URL: db.connectionString,
            DATABASE_URL: db.connectionString,
          },
        },
      );
      expect(cli.stdout).toContain("目标库：task_work_test");
      expect(cli.stdout).toContain(`目标 Blob 目录：${root}`);
      expect(cli.stdout).toContain(unknown);
      expect(inspected.legacySnapshots).toBe(1);
      expect(inspected.unownedThreads).toEqual([unknown]);
      const initialBytes =
        Number(inspected.relationSizes.checkpoint_blobs) +
        Number(inspected.relationSizes.checkpoint_writes);
      expect(initialBytes).toBeGreaterThan(10_000_000);
      // 最后一条原生 write 的真实序列化类型损坏，前面已经提交的批次必须保留。
      const damaged = (
        await pool.query<{
          type: string;
          checkpoint_id: string;
          task_id: string;
          idx: number;
        }>(
          "SELECT type,checkpoint_id,task_id,idx FROM langgraph.checkpoint_writes WHERE thread_id=$1 AND checkpoint_ns='sub' ORDER BY checkpoint_id DESC,task_id DESC,idx DESC LIMIT 1",
          [thread],
        )
      ).rows[0];
      if (!damaged) throw new Error("未创建待迁移 write");
      const parameters = [
        thread,
        damaged.checkpoint_id,
        damaged.task_id,
        damaged.idx,
      ];
      await pool.query(
        "UPDATE langgraph.checkpoint_writes SET type='invalid-legacy-type' WHERE thread_id=$1 AND checkpoint_ns='sub' AND checkpoint_id=$2 AND task_id=$3 AND idx=$4",
        parameters,
      );
      await expect(migration.convert({ batchSize: 5 })).rejects.toThrow();
      const committed = Number(
        (
          await pool.query(
            "SELECT count(*) FROM langgraph.storage_migration_progress",
          )
        ).rows[0].count,
      );
      expect(committed).toBeGreaterThan(0);
      await pool.query(
        "UPDATE langgraph.checkpoint_writes SET type=$5 WHERE thread_id=$1 AND checkpoint_ns='sub' AND checkpoint_id=$2 AND task_id=$3 AND idx=$4",
        [...parameters, damaged.type],
      );
      const resumed = await migration.convert({ batchSize: 5 });
      expect(resumed.converted).toBeGreaterThan(0);
      expect((await migration.convert({ batchSize: 5 })).converted).toBe(0);
      const checked = await migration.verify();
      expect(checked.unownedThreads).toEqual([unknown]);
      expect(await raw.getTuple(unknownConfig)).toEqual(unknownBaseline);
      // 已转换物理行被替换为不一致的原生值时，重放必须拒绝。
      const convertedRow = (
        await pool.query<{ blob: Buffer; type: string }>(
          "SELECT blob,type FROM langgraph.checkpoint_blobs WHERE thread_id=$1 AND checkpoint_ns='' AND channel='messages' AND version='1'",
          [thread],
        )
      ).rows[0];
      if (!convertedRow) throw new Error("未找到转换行");
      await pool.query(
        "UPDATE langgraph.checkpoint_blobs SET type='json',blob=$2 WHERE thread_id=$1 AND checkpoint_ns='' AND channel='messages' AND version='1'",
        [thread, Buffer.from('"changed"')],
      );
      await expect(migration.convert({ batchSize: 5 })).rejects.toThrow("冲突");
      await pool.query(
        "UPDATE langgraph.checkpoint_blobs SET type=$2,blob=$3 WHERE thread_id=$1 AND checkpoint_ns='' AND channel='messages' AND version='1'",
        [thread, convertedRow.type, convertedRow.blob],
      );
      for (const [index, config] of configs.entries())
        expect(await checkpointer.getTuple(config)).toEqual(baseline[index]);
      const archive = createCuSnapshotArchive({
        blob,
        persistence: db.persistence,
        contentStore: checkpointer.contentStore,
      });
      expect(
        Buffer.from(
          (await archive.read(db.actor, taskId, alias, bytes.length)) ?? [],
        ),
      ).toEqual(bytes);
      const hash = contentHash(bytes);
      const directory = join(
        root,
        HARNESS_CONTENT_BUCKET,
        db.instanceId,
        HARNESS_CONTENT_BUCKET,
      );
      expect(await readdir(directory)).toEqual([hash]);
      expect(
        Number(
          (
            await pool.query(
              "SELECT count(*) FROM langgraph.content_objects WHERE sha256=decode($1,'hex')",
              [hash],
            )
          ).rows[0].count,
        ),
      ).toBe(1);
      const unrelatedDir = join(db.directory, "unrelated-blobs");
      await mkdir(unrelatedDir);
      await expect(
        new HarnessStorageMigration(pool, lockPool, unrelatedDir).convert({
          batchSize: 5,
        }),
      ).rejects.toThrow();
      expect(await readdir(unrelatedDir)).toEqual([]);
      const orphanHash = await checkpointer.contentStore.putObject(
        db.instanceId,
        Buffer.from("unreferenced interrupted publication"),
      );
      const reclaimed = await migration.convert({
        batchSize: 5,
        reclaim: true,
      });
      const finalBytes =
        Number(reclaimed.after.checkpoint_blobs) +
        Number(reclaimed.after.checkpoint_writes);
      expect(finalBytes / initialBytes).toBeLessThan(0.1);
      expect((await migration.inspect()).legacySnapshots).toBe(0);
      expect(
        Buffer.from(
          (await archive.read(db.actor, taskId, alias, bytes.length)) ?? [],
        ),
      ).toEqual(bytes);
      expect(await migration.verify()).toEqual(checked);
      expect(await readdir(directory)).toEqual([hash]);
      expect(await raw.getTuple(unknownConfig)).toEqual(unknownBaseline);
      expect(
        (
          await pool.query(
            "SELECT 1 FROM langgraph.content_objects WHERE instance_id=$1 AND sha256=decode($2,'hex')",
            [db.instanceId, orphanHash],
          )
        ).rowCount,
      ).toBe(0);
      const last = configs.at(-1);
      if (!last) throw new Error("未创建 checkpoint");
      const checkpoint = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { messages: [image, new HumanMessage("new turn")] },
        channel_versions: { messages: 17 },
      };
      const appended = await checkpointer.put(
        last,
        checkpoint,
        metadata,
        checkpoint.channel_versions,
      );
      expect(
        (await checkpointer.getTuple(appended))?.checkpoint.channel_values
          .messages,
      ).toEqual(checkpoint.channel_values.messages);
      await checkpointer.putWrites(
        appended,
        [["result", "new pending write"]],
        "next-task",
      );
      expect((await checkpointer.getTuple(appended))?.pendingWrites).toEqual([
        ["next-task", "result", "new pending write"],
      ]);
      expect((await migration.verify()).unownedThreads).toEqual([unknown]);
      console.log(
        JSON.stringify({
          migrations: db.expectedMigrations,
          checkpointCount: configs.length,
          pngBytes: bytes.length,
          committedBeforeFailure: committed,
          convertedAfterResume: resumed.converted,
          initialSizes: inspected.relationSizes,
          reclaimedSizes: reclaimed.after,
          initialBytes,
          finalBytes,
          reduction: 1 - finalBytes / initialBytes,
        }),
      );
    } finally {
      await lockPool.end();
      await pool.end();
      await db.close();
    }
  },
  180_000,
);
