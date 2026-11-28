import { randomBytes, randomUUID } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import {
  type CheckpointMetadata,
  emptyCheckpoint,
  uuid6,
} from "@langchain/langgraph-checkpoint";
import pg from "pg";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { HARNESS_CONTENT_BUCKET } from "../../features/blob/types.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { withContentScope } from "./content-checkpointer.js";
import { ContentStorage, contentHash } from "./content-storage.js";
import { createSupabaseCheckpointer } from "./supabase-checkpointer.js";
import { createSupabaseStore } from "./supabase-store.js";

const metadata: CheckpointMetadata = { source: "loop", step: 1, parents: {} };

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "真实 PostgreSQL 内容根、文件去重、重放、旧格式和重启恢复",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const root = join(db.directory, "blobs");
    const blob = createLocalFsBlobStore({
      rootDir: root,
      publicBaseUrl: "http://localhost/api/blobs",
      signingSecret: "test-content",
    });
    const content = {
      blob,
      resolveScope: async () => ({ instanceId: db.instanceId }),
      readThreshold: async () => 65_536,
    };
    const create = () =>
      createSupabaseCheckpointer({
        connectionString: db.connectionString,
        content,
      });
    const first = await create();
    const second = await create();
    const raw = await createSupabaseCheckpointer({
      connectionString: db.connectionString,
    });
    let restarted: Awaited<ReturnType<typeof create>> | undefined;
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toHaveLength(0);
      const png = new PNG({ width: 256, height: 255 });
      png.data = randomBytes(png.width * png.height * 4);
      const bytes = PNG.sync.write(png, { deflateLevel: 0 });
      expect(bytes.byteLength).toBeGreaterThan(250 * 1024);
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
        content: [
          {
            type: "image",
            source_type: "base64",
            mime_type: "image/png",
            data,
          },
        ],
        tool_call_id: "image-call",
      });
      const inserted = [];
      for (let index = 1; index <= 12; index++) {
        const checkpoint = {
          ...emptyCheckpoint(),
          id: uuid6(0),
          channel_values: { messages: [image] },
          channel_versions: { messages: index },
        };
        const config = {
          configurable: { thread_id: "content", checkpoint_ns: "" },
        };
        const oldConfig = {
          configurable: { thread_id: "legacy", checkpoint_ns: "" },
        };
        const updated = await first.put(
          config,
          checkpoint,
          metadata,
          checkpoint.channel_versions,
        );
        const updatedRaw = await raw.put(
          oldConfig,
          checkpoint,
          metadata,
          checkpoint.channel_versions,
        );
        await first.putWrites(updated, [["messages", write]], "write");
        await raw.putWrites(updatedRaw, [["messages", write]], "write");
        inserted.push({ checkpoint, config, updated, updatedRaw });
      }
      const last = inserted.at(-1);
      if (!last) throw new Error("未创建 checkpoint");
      const hash = contentHash(bytes);
      const directory = join(
        root,
        HARNESS_CONTENT_BUCKET,
        db.instanceId,
        HARNESS_CONTENT_BUCKET,
      );
      expect(await readdir(directory)).toEqual([hash]);
      expect((await stat(join(directory, hash))).size).toBe(bytes.byteLength);
      expect(
        Number(
          (await pool.query("SELECT count(*) FROM langgraph.content_objects"))
            .rows[0].count,
        ),
      ).toBe(1);
      const sizes = await pool.query<{
        thread_id: string;
        field_bytes: string;
        physical_bytes: string;
      }>(
        `SELECT thread_id,sum(field_bytes) AS field_bytes,sum(physical_bytes) AS physical_bytes FROM (
       SELECT thread_id,octet_length(blob) AS field_bytes,pg_column_size(blob) AS physical_bytes FROM langgraph.checkpoint_blobs
       UNION ALL SELECT thread_id,octet_length(blob),pg_column_size(blob) FROM langgraph.checkpoint_writes
       UNION ALL SELECT thread_id,octet_length(checkpoint::text)+octet_length(metadata::text),pg_column_size(checkpoint)+pg_column_size(metadata) FROM langgraph.checkpoints
       ) data GROUP BY thread_id ORDER BY thread_id`,
      );
      const oldSize = Number(
        sizes.rows.find((row) => row.thread_id === "legacy")?.field_bytes,
      );
      const newSize = Number(
        sizes.rows.find((row) => row.thread_id === "content")?.field_bytes,
      );
      console.log(
        JSON.stringify({
          pngBytes: bytes.byteLength,
          nativeFieldBytes: oldSize,
          contentFieldBytes: newSize,
          reduction: 1 - newSize / oldSize,
          pgColumnSizes: sizes.rows,
        }),
      );
      expect(newSize / oldSize).toBeLessThanOrEqual(0.05);
      expect(
        (await first.getTuple(last.updatedRaw))?.checkpoint.channel_values
          .messages,
      ).toEqual([image]);
      expect((await first.getTuple(last.updated))?.pendingWrites).toEqual([
        ["write", "messages", write],
      ]);
      await Promise.all([
        first.put(
          last.config,
          last.checkpoint,
          metadata,
          last.checkpoint.channel_versions,
        ),
        second.put(
          last.config,
          last.checkpoint,
          metadata,
          last.checkpoint.channel_versions,
        ),
      ]);
      await Promise.all([
        first.putWrites(last.updated, [["messages", write]], "write"),
        second.putWrites(last.updated, [["messages", write]], "write"),
      ]);
      await expect(
        first.put(
          last.config,
          {
            ...last.checkpoint,
            channel_values: { messages: [new HumanMessage("conflict")] },
          },
          metadata,
          last.checkpoint.channel_versions,
        ),
      ).rejects.toThrow("冲突");
      await expect(
        first.putWrites(last.updated, [["messages", "conflict"]], "write"),
      ).rejects.toThrow("冲突");
      const namespaceCheckpoint = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { messages: [image] },
        channel_versions: { messages: 1 },
      };
      const [sub] = await Promise.all([
        first.put(
          { configurable: { thread_id: "content", checkpoint_ns: "sub" } },
          namespaceCheckpoint,
          metadata,
          namespaceCheckpoint.channel_versions,
        ),
        second.put(
          { configurable: { thread_id: "parallel", checkpoint_ns: "" } },
          namespaceCheckpoint,
          metadata,
          namespaceCheckpoint.channel_versions,
        ),
      ]);
      expect(await readdir(directory)).toEqual([hash]);
      expect(
        (await first.getTuple(sub))?.checkpoint.channel_values.messages,
      ).toEqual([image]);
      await expect(
        withContentScope({ instanceId: randomUUID() }, () =>
          first.getTuple(last.updated),
        ),
      ).rejects.toThrow();
      await expect(
        new ContentStorage(pool, blob).getObject(randomUUID(), hash),
      ).rejects.toThrow("缺失");

      const payload = {
        variant: `data:image/png;base64,${data.replace(/=+$/u, "").replace(/.{76}/gu, "$&\n")}`,
        text: "中文😀\ud800".repeat(20_000),
        disguised: { type: "kfw-value-v1", data: hash },
        bytes: new Uint8Array([1, 2, 3]),
      };
      const extra = {
        ...emptyCheckpoint(),
        id: uuid6(0),
        channel_values: { payload },
        channel_versions: { payload: 1 },
      };
      const largeMetadata = "中文😀".repeat(20_000);
      const extraConfig = await first.put(
        { configurable: { thread_id: "extra", checkpoint_ns: "" } },
        extra,
        { ...metadata, large: largeMetadata } as CheckpointMetadata,
        extra.channel_versions,
      );
      const restored = await second.getTuple(extraConfig);
      expect(restored?.checkpoint.channel_values.payload).toEqual(payload);
      expect(restored?.metadata).toMatchObject({ large: largeMetadata });
      const filtered = [];
      for await (const tuple of first.list(
        { configurable: { thread_id: "extra" } },
        { filter: { large: largeMetadata }, limit: 1 },
      ))
        filtered.push(tuple.checkpoint.id);
      expect(filtered).toEqual([extra.id]);
      restarted = await create();
      expect(
        (await restarted.getTuple(last.updated))?.checkpoint.channel_values
          .messages,
      ).toEqual([image]);
      await first.deleteThread("parallel");
      await expect(
        second.getTuple({
          configurable: { thread_id: "parallel", checkpoint_ns: "" },
        }),
      ).rejects.toThrow("撤销");
      await expect(
        second.put(
          { configurable: { thread_id: "parallel", checkpoint_ns: "" } },
          namespaceCheckpoint,
          metadata,
          namespaceCheckpoint.channel_versions,
        ),
      ).rejects.toThrow("撤销");
      await raw.deleteThread("parallel");
      expect(
        Number(
          (
            await pool.query(
              "SELECT count(*) FROM langgraph.checkpoint_storage_roots WHERE thread_id='parallel'",
            )
          ).rows[0].count,
        ),
      ).toBe(0);

      await pool.query("CREATE ROLE kfw_content_test_runtime NOLOGIN");
      await pool.query(
        "GRANT USAGE ON SCHEMA langgraph TO kfw_content_test_runtime",
      );
      await pool.query(
        "GRANT SELECT ON ALL TABLES IN SCHEMA langgraph TO kfw_content_test_runtime",
      );
      // 测试专属角色没有 DDL 权限；允许查看 SDK 历史账本以验证只读启动。
      await pool.query("ALTER ROLE kfw_content_test_runtime BYPASSRLS");
      const restrictedUrl = new URL(db.connectionString);
      restrictedUrl.searchParams.set(
        "options",
        "-c role=kfw_content_test_runtime",
      );
      const restricted = await createSupabaseCheckpointer({
        connectionString: restrictedUrl.toString(),
        content,
      });
      const store = await createSupabaseStore({
        connectionString: restrictedUrl.toString(),
      });
      await restricted.end();
      await store.stop();
    } finally {
      await Promise.all([
        first.end(),
        second.end(),
        raw.end(),
        restarted?.end(),
        pool.end(),
      ]);
      await db.close();
    }
  },
  180_000,
);
