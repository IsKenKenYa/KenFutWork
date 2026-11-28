import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  type ChannelVersions,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
  WRITES_IDX_MAP,
} from "@langchain/langgraph-checkpoint";
import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import type pg from "pg";
import type { BlobStore } from "../../features/blob/types.js";
import { CONTENT_TYPE, ContentCodec } from "./content-codec.js";
import { ContentStorage } from "./content-storage.js";

export type ContentScope = {
  instanceId: string;
  rootTaskId?: string;
  threadId?: string;
  scopeGeneration?: number;
  branchGeneration?: number;
};
const contentScope = new AsyncLocalStorage<ContentScope>();

export function withContentScope<T>(
  scope: ContentScope,
  operation: () => T,
): T {
  return contentScope.run(scope, operation);
}

export async function* streamWithContentScope<T>(
  scope: ContentScope,
  stream: AsyncGenerator<T>,
): AsyncGenerator<T> {
  try {
    for (;;) {
      const item = await withContentScope(scope, () => stream.next());
      if (item.done) return;
      yield item.value;
    }
  } finally {
    await withContentScope(scope, () => stream.return(undefined));
  }
}

type Serialized = [string, Uint8Array];
type Envelope = { type: string; data: string };
class EncodedValue {
  constructor(readonly serialized: Serialized) {}
}

function envelope([type, data]: Serialized): Envelope {
  return { type, data: Buffer.from(data).toString("hex") };
}

function threadFrom(config: RunnableConfig): string {
  const thread = config.configurable?.thread_id;
  if (typeof thread !== "string" || !thread)
    throw new Error("缺少持久化 thread ID。");
  return thread;
}

type StoredValue = { type: string; blob: Buffer | null };

/** SDK 仍负责实际 checkpoint 事务，独立连接持有 thread 锁并验证重放。 */
export class ContentCheckpointer extends BaseCheckpointSaver {
  private readonly delegate: PostgresSaver;
  private readonly codec: ContentCodec;

  constructor(
    private readonly options: {
      pool: pg.Pool;
      lockPool: pg.Pool;
      blob: BlobStore;
      resolveScope: () => Promise<ContentScope>;
      readThreshold: (scope: ContentScope) => Promise<number>;
    },
  ) {
    super();
    const native = this.serde;
    this.codec = new ContentCodec(
      new ContentStorage(options.pool, options.blob),
      native,
    );
    this.delegate = new PostgresSaver(
      options.pool,
      {
        dumpsTyped: (value) =>
          value instanceof EncodedValue
            ? Promise.resolve(value.serialized)
            : native.dumpsTyped(value),
        loadsTyped: (type, data) => {
          if (type !== CONTENT_TYPE) return native.loadsTyped(type, data);
          const scope = contentScope.getStore();
          if (!scope) throw new Error("内容读取缺少实例归属。");
          return this.codec.decode(scope.instanceId, type, data);
        },
      },
      { schema: "langgraph" },
    );
  }

  private async scope(): Promise<ContentScope> {
    return contentScope.getStore() ?? this.options.resolveScope();
  }

  private async validateTask(
    client: pg.PoolClient,
    scope: ContentScope,
  ): Promise<void> {
    if (!scope.rootTaskId || scope.scopeGeneration === undefined) return;
    const result = await client.query<{ valid: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM public.code_ui_sessions WHERE instance_id=$1 AND id=$2
         AND root_session_id=$2 AND deleted_at IS NULL AND execution_state='ready'
         AND scope_generation=$3 AND ($4::bigint IS NULL OR branch_generation=$4)) AS valid`,
      [
        scope.instanceId,
        scope.rootTaskId,
        scope.scopeGeneration,
        scope.branchGeneration ?? null,
      ],
    );
    if (!result.rows[0]?.valid) throw new Error("持久化 Task 授权代际已失效。");
  }

  private async locked<T>(
    thread: string,
    operation: (client: pg.PoolClient, scope: ContentScope) => Promise<T>,
    allowRevoked = false,
  ): Promise<T> {
    const scope = await this.scope();
    if (scope.threadId && scope.threadId !== thread)
      throw new Error("持久化 thread 不属于当前 Run。");
    const client = await this.options.lockPool.connect();
    const key = `harness-thread:${thread}`;
    let failed = false;
    const onError = () => {
      failed = true;
    };
    client.on("error", onError);
    try {
      await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", [
        key,
      ]);
      await this.validateTask(client, scope);
      await client.query(
        `INSERT INTO langgraph.thread_owners(thread_id,instance_id,root_task_id)
         VALUES ($1,$2,COALESCE($3::uuid,(SELECT COALESCE(s.root_session_id,c.id) FROM public.chat_sessions c
           LEFT JOIN public.code_ui_sessions s ON s.instance_id=c.instance_id AND s.chat_session_id=c.id
           WHERE c.thread_id=$1 AND c.instance_id=$2 LIMIT 1))) ON CONFLICT DO NOTHING`,
        [thread, scope.instanceId, scope.rootTaskId ?? null],
      );
      const owner = (
        await client.query<{
          instance_id: string;
          root_task_id: string | null;
          status: string;
        }>(
          "SELECT instance_id,root_task_id,status FROM langgraph.thread_owners WHERE thread_id=$1",
          [thread],
        )
      ).rows[0];
      if (
        !owner ||
        owner.instance_id !== scope.instanceId ||
        (scope.rootTaskId &&
          owner.root_task_id &&
          scope.rootTaskId !== owner.root_task_id) ||
        (!allowRevoked && owner.status !== "active")
      )
        throw new Error("持久化 thread 归属无效或已撤销。");
      if (scope.rootTaskId && !owner.root_task_id)
        await client.query(
          "UPDATE langgraph.thread_owners SET root_task_id=$2,updated_at=now() WHERE thread_id=$1",
          [thread, scope.rootTaskId],
        );
      const result = await withContentScope(scope, () =>
        operation(client, scope),
      );
      await this.validateTask(client, scope);
      await client.query("SELECT 1");
      if (failed) throw new Error("持久化锁连接已断开。");
      return result;
    } finally {
      try {
        if (!failed)
          await client.query(
            "SELECT pg_advisory_unlock(hashtextextended($1,0))",
            [key],
          );
      } catch {
        failed = true;
      } finally {
        client.off("error", onError);
        client.release(failed);
      }
    }
  }

  private async assertReplay(
    scope: ContentScope,
    stored: StoredValue | undefined,
    value: Serialized,
  ): Promise<void> {
    if (!stored) return;
    const [type, bytes] = value;
    if (stored.type === type && Buffer.from(stored.blob ?? []).equals(bytes))
      return;
    if (
      stored.type !== "empty" &&
      type !== "empty" &&
      stored.blob &&
      isDeepStrictEqual(
        await this.codec.decode(scope.instanceId, stored.type, stored.blob),
        await this.codec.decode(scope.instanceId, type, bytes),
      )
    )
      return;
    throw new Error("持久化版本重放内容冲突。");
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    newVersions: ChannelVersions,
  ): Promise<RunnableConfig> {
    const thread = threadFrom(config);
    const ns = config.configurable?.checkpoint_ns ?? "";
    return this.locked(thread, async (client, scope) => {
      const threshold = await this.options.readThreshold(scope);
      const old = (
        await client.query<{ parent_checkpoint_id: string | null }>(
          "SELECT parent_checkpoint_id FROM langgraph.checkpoints WHERE thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3",
          [thread, ns, checkpoint.id],
        )
      ).rows[0];
      if (
        old &&
        old.parent_checkpoint_id !==
          (config.configurable?.checkpoint_id ?? null)
      )
        throw new Error("checkpoint 父版本重放冲突。");
      const values = { ...checkpoint.channel_values };
      for (const [channel, version] of Object.entries(newVersions)) {
        const present = channel in values;
        const encoded: Serialized = present
          ? await this.codec.encode(
              scope.instanceId,
              values[channel],
              threshold,
            )
          : ["empty", new Uint8Array()];
        const previous = (
          await client.query<StoredValue>(
            "SELECT type,blob FROM langgraph.checkpoint_blobs WHERE thread_id=$1 AND checkpoint_ns=$2 AND channel=$3 AND version=$4",
            [thread, ns, channel, String(version)],
          )
        ).rows[0];
        await this.assertReplay(scope, previous, encoded);
        if (present) values[channel] = new EncodedValue(encoded);
      }
      const {
        v,
        id,
        ts,
        channel_versions,
        versions_seen,
        channel_values: _values,
        ...extra
      } = checkpoint;
      const extraValue = Object.keys(extra).length
        ? {
            kfw_extra: envelope(
              await this.codec.encode(scope.instanceId, extra, threshold),
            ),
          }
        : {};
      const persisted = {
        v,
        id,
        ts,
        channel_versions,
        versions_seen,
        channel_values: values,
        ...extraValue,
      };
      const persistedMetadata = {
        kfw_format: 1,
        serialized: envelope(
          await this.codec.encode(scope.instanceId, metadata, threshold),
        ),
      } as unknown as CheckpointMetadata;
      return this.delegate.put(
        config,
        persisted,
        persistedMetadata,
        newVersions,
      );
    });
  }

  async putWrites(
    config: RunnableConfig,
    writes: PendingWrite[],
    taskId: string,
  ): Promise<void> {
    const thread = threadFrom(config);
    return this.locked(thread, async (client, scope) => {
      const threshold = await this.options.readThreshold(scope);
      const mutable = writes.every(([channel]) => channel in WRITES_IDX_MAP);
      const persisted: PendingWrite[] = [];
      for (const [index, [channel, value]] of writes.entries()) {
        const encoded = await this.codec.encode(
          scope.instanceId,
          value,
          threshold,
        );
        if (!mutable) {
          const previous = (
            await client.query<StoredValue & { channel: string }>(
              "SELECT channel,type,blob FROM langgraph.checkpoint_writes WHERE thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3 AND task_id=$4 AND idx=$5",
              [
                thread,
                config.configurable?.checkpoint_ns ?? "",
                config.configurable?.checkpoint_id,
                taskId,
                WRITES_IDX_MAP[channel] ?? index,
              ],
            )
          ).rows[0];
          if (previous && previous.channel !== channel)
            throw new Error("pending write 通道重放冲突。");
          await this.assertReplay(scope, previous, encoded);
        }
        persisted.push([channel, new EncodedValue(encoded)]);
      }
      await this.delegate.putWrites(config, persisted, taskId);
    });
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    return this.locked(threadFrom(config), async (client, scope) => {
      const tuple = await this.delegate.getTuple(config);
      if (!tuple) return undefined;
      const row = (
        await client.query<{ content_format: number }>(
          "SELECT content_format FROM langgraph.checkpoints WHERE thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3",
          [
            tuple.config.configurable?.thread_id,
            tuple.config.configurable?.checkpoint_ns,
            tuple.checkpoint.id,
          ],
        )
      ).rows[0];
      if (row?.content_format === 1) {
        const metadata = tuple.metadata as unknown as { serialized: Envelope };
        tuple.metadata = (await this.codec.decode(
          scope.instanceId,
          metadata.serialized.type,
          Buffer.from(metadata.serialized.data, "hex"),
        )) as CheckpointMetadata;
        const { kfw_extra, ...checkpoint } = tuple.checkpoint as Checkpoint & {
          kfw_extra?: Envelope;
        };
        tuple.checkpoint = kfw_extra
          ? {
              ...checkpoint,
              ...((await this.codec.decode(
                scope.instanceId,
                kfw_extra.type,
                Buffer.from(kfw_extra.data, "hex"),
              )) as object),
            }
          : checkpoint;
      }
      return tuple;
    });
  }

  async *list(
    config: RunnableConfig,
    options?: CheckpointListOptions,
  ): AsyncGenerator<CheckpointTuple> {
    const scope = await this.scope();
    const selected = config?.configurable?.thread_id;
    if (selected) await this.locked(threadFrom(config), async () => {});
    const rows = await this.options.pool.query<{
      thread_id: string;
      checkpoint_ns: string;
      checkpoint_id: string;
    }>(
      `SELECT c.thread_id,c.checkpoint_ns,c.checkpoint_id FROM langgraph.checkpoints c
       JOIN langgraph.thread_owners o ON o.thread_id=c.thread_id
       WHERE o.instance_id=$1 AND o.status='active' AND ($2::text IS NULL OR c.thread_id=$2)
         AND ($3::text IS NULL OR c.checkpoint_ns=$3) AND ($4::text IS NULL OR c.checkpoint_id=$4)
         AND ($5::text IS NULL OR c.checkpoint_id<$5)
       ORDER BY c.checkpoint_id DESC,c.thread_id,c.checkpoint_ns`,
      [
        scope.instanceId,
        selected ?? null,
        config?.configurable?.checkpoint_ns ?? null,
        config?.configurable?.checkpoint_id ?? null,
        options?.before?.configurable?.checkpoint_id ?? null,
      ],
    );
    let count = 0;
    for (const row of rows.rows) {
      if (options?.limit !== undefined && count >= options.limit) return;
      const tuple = await withContentScope(scope, () =>
        this.getTuple({ configurable: row }),
      );
      if (!tuple) continue;
      if (options?.filter) {
        const [, bytes] = await this.serde.dumpsTyped(tuple.metadata);
        const match = await this.options.pool.query<{ matches: boolean }>(
          "SELECT $1::jsonb @> $2::jsonb AS matches",
          [Buffer.from(bytes).toString("utf8"), JSON.stringify(options.filter)],
        );
        if (!match.rows[0]?.matches) continue;
      }
      count++;
      yield tuple;
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.locked(
      threadId,
      async (client) => {
        await client.query(
          "UPDATE langgraph.thread_owners SET status='revoked',revoked_generation=revoked_generation+1,updated_at=now() WHERE thread_id=$1 AND status='active'",
          [threadId],
        );
      },
      true,
    );
  }

  getNextVersion(current: number | undefined): number {
    return this.delegate.getNextVersion(current);
  }

  async end(): Promise<void> {
    await Promise.all([this.delegate.end(), this.options.lockPool.end()]);
  }
}
