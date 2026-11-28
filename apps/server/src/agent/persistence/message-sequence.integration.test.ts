import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  BaseMessage,
  HumanMessage,
  RemoveMessage,
} from "@langchain/core/messages";
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  END,
  REMOVE_ALL_MESSAGES,
  Send,
  START,
  StateGraph,
} from "@langchain/langgraph";
import {
  type CheckpointTuple,
  emptyCheckpoint,
} from "@langchain/langgraph-checkpoint";
import { ChatOpenAI } from "@langchain/openai";
import { createDeepAgent } from "deepagents";
import pg from "pg";
import { PNG } from "pngjs";
import { expect, it } from "vitest";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { createTaskWorkDatabase } from "../../features/task-work/test-postgres-schema.js";
import { createNativeContextArchiveReader } from "../native-context-archive.js";
import { createNativeContextBranchService } from "../native-context-branch.js";
import { encodeNativeContextReference } from "../native-context-reference.js";
import { ContentCheckpointer } from "./content-checkpointer.js";
import { contentHash } from "./content-storage.js";
import {
  immutableMessageState,
  immutableMessagesValue,
} from "./message-versions.js";
import { createSupabaseCheckpointer } from "./supabase-checkpointer.js";
import { createSupabaseStore } from "./supabase-store.js";

function config(thread: string): RunnableConfig {
  return { configurable: { thread_id: thread, checkpoint_ns: "" } };
}

async function measure(pool: pg.Pool) {
  const row = (
    await pool.query<{
      messages: string;
      sequences: string;
      body: string;
      index: string;
      objects: string;
      roots: string;
    }>(`SELECT
    (SELECT count(*) FROM langgraph.value_nodes WHERE kind='message') AS messages,
    (SELECT count(*) FROM langgraph.value_nodes WHERE kind='seq') AS sequences,
    (SELECT coalesce(sum(octet_length(payload)),0) FROM langgraph.value_nodes WHERE kind='message') AS body,
    (SELECT coalesce(sum(octet_length(payload)),0) FROM langgraph.value_nodes WHERE kind='seq')+
    (SELECT coalesce(sum(octet_length(parent_hash)+coalesce(octet_length(child_hash),0)+coalesce(octet_length(object_sha256),0)+4),0) FROM langgraph.value_node_edges) AS index,
    (SELECT coalesce(sum(stored_length),0) FROM langgraph.content_objects) AS objects,
    (SELECT count(*) FROM langgraph.checkpoint_storage_roots) AS roots`)
  ).rows[0];
  if (!row) throw new Error("存储统计缺失");
  return {
    messages: Number(row.messages),
    sequences: Number(row.sequences),
    body: Number(row.body),
    index: Number(row.index),
    objects: Number(row.objects),
    roots: Number(row.roots),
  };
}

function messages(tuple: CheckpointTuple | undefined): BaseMessage[] {
  const value = tuple?.checkpoint.channel_values.messages;
  if (!Array.isArray(value) || !value.every(BaseMessage.isInstance))
    throw new Error("消息恢复失败");
  return value;
}

it.skipIf(process.env.RUN_CODE_UI_INTEGRATION !== "1")(
  "真实 PG Graph 追加增长、冷启动、图片去重、分支和历史归档",
  async () => {
    const db = await createTaskWorkDatabase();
    const pool = new pg.Pool({ connectionString: db.connectionString });
    const blob = createLocalFsBlobStore({
      rootDir: join(db.directory, "blobs"),
      signingSecret: "sequence-test",
      publicBaseUrl: "http://localhost/api/blobs",
    });
    const create = async () => {
      const saver = await createSupabaseCheckpointer({
        connectionString: db.connectionString,
        content: {
          blob,
          resolveScope: async () => ({ instanceId: db.instanceId }),
          readThreshold: async () => 65_536,
        },
      });
      if (!(saver instanceof ContentCheckpointer))
        throw new Error("内容适配器未装配");
      return saver;
    };
    const saver = await create();
    const store = await createSupabaseStore({
      connectionString: db.connectionString,
    });
    let cold: ContentCheckpointer | undefined;
    try {
      expect(db.replayed).toHaveLength(db.expectedMigrations);
      expect(db.secondReplay).toHaveLength(0);
      let encodedBytes = 0;
      let encodedMessages = 0;
      const nativeDumps = saver.serde.dumpsTyped.bind(saver.serde);
      saver.serde.dumpsTyped = async (value) => {
        const result = await nativeDumps(value);
        if (BaseMessage.isInstance(value)) {
          encodedBytes += result[1].byteLength;
          encodedMessages++;
        }
        return result;
      };
      const runs: {
        steps: number;
        bytes: number;
        encodedBytes: number;
        encodedMessages: number;
        durationMs: number;
      }[] = [];
      for (const steps of [1000, 2000, 4000]) {
        const thread = `text-${steps}`;
        const before = await measure(pool);
        encodedBytes = 0;
        encodedMessages = 0;
        const graph = new StateGraph(immutableMessageState)
          .addNode("append", (state) => ({
            messages: [
              new HumanMessage({
                id: `${thread}-${String(state.messages.length).padStart(5, "0")}`,
                content: "文本".repeat(128),
              }),
            ],
          }))
          .addEdge(START, "append")
          .addConditionalEdges("append", (state) =>
            state.messages.length >= steps ? END : "append",
          )
          .compile({ checkpointer: saver });
        const started = performance.now();
        const result = await graph.invoke(
          { messages: [] },
          { ...config(thread), recursionLimit: steps + 10, durability: "sync" },
        );
        const durationMs = Math.round(performance.now() - started);
        expect(result.messages).toHaveLength(steps);
        const after = await measure(pool);
        const bytes =
          after.body -
          before.body +
          after.index -
          before.index +
          after.objects -
          before.objects;
        expect(after.messages - before.messages).toBe(steps);
        runs.push({ steps, bytes, encodedBytes, encodedMessages, durationMs });
        console.log(
          JSON.stringify({
            phase2Text: runs.at(-1),
            messageVersions: after.messages - before.messages,
            sequenceNodes: after.sequences - before.sequences,
          }),
        );
        if (runs.length > 1) {
          const previous = runs[runs.length - 2];
          if (!previous) throw new Error("基准记录缺失");
          expect(bytes / previous.bytes).toBeLessThanOrEqual(2.5);
          expect(encodedBytes / previous.encodedBytes).toBeLessThanOrEqual(2.5);
        }
      }
      cold = await create();
      const restored = messages(await cold.getTuple(config("text-4000")));
      expect(restored.map((message) => message.id)).toEqual(
        Array.from(
          { length: 4000 },
          (_, index) => `text-4000-${String(index).padStart(5, "0")}`,
        ),
      );
      const png = new PNG({ width: 64, height: 64 });
      png.data.fill(167);
      const image = PNG.sync.write(png, { deflateLevel: 0 });
      const imageMessage = (index: number) =>
        new HumanMessage({
          id: `png-${index}`,
          content: [
            {
              type: "image_url",
              image_url: {
                url: `data:image/png;base64,${image.toString("base64")}`,
              },
            },
          ],
        });
      let current = config("images");
      let values: BaseMessage[] = [];
      let middle: RunnableConfig | undefined;
      const beforeImages = await measure(pool);
      for (let index = 0; index < 865; index++) {
        values = immutableMessagesValue.reducer(values, [imageMessage(index)]);
        const checkpoint = {
          ...emptyCheckpoint(),
          channel_values: { messages: values },
          channel_versions: { messages: index + 1 },
        };
        current = await saver.put(
          current,
          checkpoint,
          { source: "loop", step: index, parents: {} },
          checkpoint.channel_versions,
        );
        if (index === 11) middle = current;
      }
      const afterImages = await measure(pool);
      expect(afterImages.messages - beforeImages.messages).toBe(865);
      expect(afterImages.objects - beforeImages.objects).toBe(image.byteLength);
      expect(
        (
          await pool.query(
            "SELECT count(*)::int AS count FROM langgraph.content_objects WHERE sha256=$1",
            [Buffer.from(contentHash(image), "hex")],
          )
        ).rows[0]?.count,
      ).toBe(1);
      expect(messages(await cold.getTuple(current))).toEqual(values);
      console.log(
        JSON.stringify({
          phase2Images: {
            steps: 865,
            pngBytes: image.byteLength,
            uniqueImageBytes: afterImages.objects - beforeImages.objects,
            messageVersions: afterImages.messages - beforeImages.messages,
            sequenceNodes: afterImages.sequences - beforeImages.sequences,
          },
        }),
      );
      if (!middle) throw new Error("中间 checkpoint 缺失");
      const original = await cold.getTuple(middle);
      const reference = encodeNativeContextReference("images", middle);
      if (!reference) throw new Error("历史引用缺失");
      const branch = createNativeContextBranchService({
        agentPersistenceService: {
          getPersistence: async () => ({ checkpointer: cold ?? saver, store }),
        },
      });
      const beforeBranch = await measure(pool);
      const target = `branch-${randomUUID()}`;
      const copied = await branch.clone({
        sourceThreadId: "images",
        targetThreadId: target,
        reference,
      });
      if (!copied) throw new Error("分支引用缺失");
      const targetTuple = await cold.getTuple(config(target));
      expect(messages(targetTuple)).toEqual(messages(original));
      const afterBranch = await measure(pool);
      expect(afterBranch.messages).toBe(beforeBranch.messages);
      expect(afterBranch.sequences).toBe(beforeBranch.sequences);
      expect(afterBranch.objects).toBe(beforeBranch.objects);
      expect(afterBranch.roots).toBeGreaterThan(beforeBranch.roots);
      const sharedRoots = await pool.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM langgraph.checkpoint_storage_roots s JOIN langgraph.checkpoint_storage_roots t ON t.instance_id=s.instance_id AND t.node_hash=s.node_hash AND t.version=s.version AND t.channel=s.channel WHERE s.thread_id='images' AND t.thread_id=$1 AND s.channel='messages'`,
        [target],
      );
      expect(sharedRoots.rows[0]?.count).toBe(12);
      const agent = createDeepAgent({
        model: new ChatOpenAI({
          model: "gpt-4o-mini",
          apiKey: "unused-local-archive",
        }),
        stateSchema: immutableMessageState,
        checkpointer: cold,
      });
      let authorizations = 0;
      const reader = createNativeContextArchiveReader(agent, async () => {
        authorizations++;
      });
      const archive = await reader({ reference, limit: 32_000_000 });
      expect(archive.text).toBe(JSON.stringify(messages(original)));
      expect(
        (await reader({ reference: copied, limit: 32_000_000 })).text,
      ).toBe(archive.text);
      expect(authorizations).toBe(4);
      const resumed = immutableMessagesValue.reducer(messages(original), [
        new HumanMessage({ id: "resumed", content: "resume" }),
      ]);
      const checkpoint = {
        ...emptyCheckpoint(),
        channel_values: { messages: resumed },
        channel_versions: { messages: 10000 },
      };
      const resumedConfig = await cold.put(
        middle,
        checkpoint,
        { source: "update", step: 10000, parents: {} },
        checkpoint.channel_versions,
      );
      expect(messages(await cold.getTuple(resumedConfig))).toEqual(resumed);
      expect(messages(await cold.getTuple(middle))).toEqual(messages(original));
      const compact = immutableMessagesValue.reducer(resumed, [
        new RemoveMessage({ id: REMOVE_ALL_MESSAGES }),
        new HumanMessage({ id: "summary", content: "摘要" }),
        resumed[resumed.length - 1] as BaseMessage,
      ]);
      const compacted = {
        ...emptyCheckpoint(),
        channel_values: {
          messages: compact,
          __pregel_tasks: [new Send("next", { messages: compact })],
        },
        channel_versions: { messages: 10001, __pregel_tasks: 10001 },
      };
      const compactConfig = await cold.put(
        resumedConfig,
        compacted,
        { source: "update", step: 10001, parents: {} },
        compacted.channel_versions,
      );
      await cold.putWrites(
        compactConfig,
        [["__pregel_tasks", new Send("next", { messages: compact })]],
        "next-task",
      );
      const recovered = await cold.getTuple(compactConfig);
      expect(messages(recovered)).toEqual(compact);
      expect(recovered?.checkpoint.channel_values.__pregel_tasks).toMatchObject(
        [{ node: "next", args: { messages: compact } }],
      );
      expect(recovered?.pendingWrites?.[0]?.[2]).toMatchObject({
        node: "next",
        args: { messages: compact },
      });
    } finally {
      await cold?.end();
      await saver.end();
      await store.stop();
      await pool.end();
      await db.close();
    }
  },
  300_000,
);
