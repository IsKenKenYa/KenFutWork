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
import {
  CONTENT_TYPE,
  ContentCodec,
  containsMessageSequence,
} from "./content-codec.js";
import { ContentGc, type ContentGcOptions } from "./content-gc.js";
import { withHarnessInstanceLock } from "./content-lock.js";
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
  readonly contentStore: ContentStorage;
  private readonly gcService: ContentGc;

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
    this.contentStore = new ContentStorage(
      options.pool,
      options.blob,
      options.lockPool,
    );
    this.codec = new ContentCodec(this.contentStore, native);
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
    this.gcService = new ContentGc({
      pool: options.pool,
      lockPool: options.lockPool,
      blob: options.blob,
      deleteThread: (threadId) => this.delegate.deleteThread(threadId),
    });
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
    return withHarnessInstanceLock(
      this.options.lockPool,
      scope.instanceId,
      false,
      async (client) => {
        const key = `harness-thread:${thread}`;
        try {
          await client.query(
            "SELECT pg_advisory_lock(hashtextextended($1,0))",
            [key],
          );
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
          if (owner.root_task_id && !allowRevoked) {
            const unavailable = await client.query(
              `SELECT 1 FROM public.code_ui_sessions WHERE instance_id=$1 AND id=$2
           AND (deleted_at IS NOT NULL OR execution_state='revoking')`,
              [scope.instanceId, owner.root_task_id],
            );
            if (unavailable.rowCount)
              throw new Error("持久化 Task 授权已撤销。");
          }
          if (scope.rootTaskId && !allowRevoked) {
            await client.query(
              `SELECT langgraph.hold_thread_reference($1,'task',id,$2,id)
          FROM public.code_ui_sessions WHERE instance_id=$1 AND id=$3 AND deleted_at IS NULL`,
              [scope.instanceId, thread, scope.rootTaskId],
            );
          }
          const result = await withContentScope(scope, () =>
            operation(client, scope),
          );
          await this.validateTask(client, scope);
          return result;
        } finally {
          await client.query(
            "SELECT pg_advisory_unlock(hashtextextended($1,0))",
            [key],
          );
        }
      },
    );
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

  private async parentRoot(
    client: pg.PoolClient,
    config: RunnableConfig,
    channel: string,
  ): Promise<string | undefined> {
    const parent = config.configurable?.checkpoint_id;
    if (typeof parent !== "string") return undefined;
    const row = (
      await client.query<StoredValue>(
        `SELECT b.type,b.blob FROM langgraph.checkpoints c JOIN langgraph.checkpoint_blobs b
       ON b.thread_id=c.thread_id AND b.checkpoint_ns=c.checkpoint_ns AND b.channel=$4
       AND b.version=c.checkpoint->'channel_versions'->>$4
       WHERE c.thread_id=$1 AND c.checkpoint_ns=$2 AND c.checkpoint_id=$3`,
        [
          threadFrom(config),
          config.configurable?.checkpoint_ns ?? "",
          parent,
          channel,
        ],
      )
    ).rows[0];
    return row?.type === CONTENT_TYPE ? row.blob?.toString("hex") : undefined;
  }

  private async sequenceOptions(
    client: pg.PoolClient,
    config: RunnableConfig,
    channel: string,
    value: unknown,
    rememberSequence: boolean,
  ) {
    const messages = channel === "messages";
    const hasSequence =
      messages && Array.isArray(value)
        ? rememberSequence || value.length > 1
        : containsMessageSequence(value);
    const previousRoot = hasSequence
      ? ((await this.parentRoot(client, config, channel)) ??
        (messages
          ? undefined
          : await this.parentRoot(client, config, "messages")))
      : undefined;
    return { messages, previousRoot, rememberSequence };
  }

  async put(
    config: RunnableConfig,
    checkpoint: Checkpoint,
    metadata: CheckpointMetadata,
    newVersions: ChannelVersions,
    source?: CheckpointTuple,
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
        const sourceValue =
          source &&
          present &&
          source.checkpoint.channel_values[channel] === values[channel]
            ? (
                await client.query<StoredValue>(
                  `SELECT b.type,b.blob FROM langgraph.checkpoint_blobs b JOIN langgraph.thread_owners o ON o.thread_id=b.thread_id
                   JOIN langgraph.checkpoints c ON c.thread_id=b.thread_id AND c.checkpoint_ns=b.checkpoint_ns AND b.version=c.checkpoint->'channel_versions'->>b.channel
             WHERE o.instance_id=$1 AND o.status='active' AND b.thread_id=$2 AND b.checkpoint_ns=$3 AND b.channel=$4 AND b.version=$5 AND c.checkpoint_id=$6`,
                  [
                    scope.instanceId,
                    threadFrom(source.config),
                    source.config.configurable?.checkpoint_ns ?? "",
                    channel,
                    String(source.checkpoint.channel_versions[channel]),
                    source.checkpoint.id,
                  ],
                )
              ).rows[0]
            : undefined;
        const encoded: Serialized = present
          ? sourceValue?.type === CONTENT_TYPE && sourceValue.blob
            ? [sourceValue.type, sourceValue.blob]
            : await this.codec.encode(
                scope.instanceId,
                values[channel],
                threshold,
                await this.sequenceOptions(
                  client,
                  config,
                  channel,
                  values[channel],
                  true,
                ),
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
    source?: CheckpointTuple,
  ): Promise<void> {
    const thread = threadFrom(config);
    return this.locked(thread, async (client, scope) => {
      const threshold = await this.options.readThreshold(scope);
      const mutable = writes.every(([channel]) => channel in WRITES_IDX_MAP);
      const persisted: PendingWrite[] = [];
      const sourceWrites = source?.pendingWrites?.filter(
        ([id]) => id === taskId,
      );
      for (const [index, [channel, value]] of writes.entries()) {
        const sourceWrite = sourceWrites?.[index];
        const original =
          source && sourceWrite?.[1] === channel && sourceWrite[2] === value
            ? (
                await client.query<StoredValue>(
                  `SELECT w.type,w.blob FROM langgraph.checkpoint_writes w JOIN langgraph.thread_owners o ON o.thread_id=w.thread_id
           WHERE o.instance_id=$1 AND o.status='active' AND w.thread_id=$2 AND w.checkpoint_ns=$3 AND w.checkpoint_id=$4 AND w.task_id=$5 AND w.idx=$6 AND w.channel=$7`,
                  [
                    scope.instanceId,
                    threadFrom(source.config),
                    source.config.configurable?.checkpoint_ns ?? "",
                    source.checkpoint.id,
                    taskId,
                    WRITES_IDX_MAP[channel] ?? index,
                    channel,
                  ],
                )
              ).rows[0]
            : undefined;
        const encoded: Serialized =
          original?.type === CONTENT_TYPE && original.blob
            ? [original.type, original.blob]
            : await this.codec.encode(
                scope.instanceId,
                value,
                threshold,
                await this.sequenceOptions(
                  client,
                  config,
                  channel,
                  value,
                  false,
                ),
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

  /** 只读取准确父链的身份，分支逐个恢复和复制 checkpoint 正文。 */
  async ancestorConfigs(config: RunnableConfig): Promise<RunnableConfig[]> {
    const thread = threadFrom(config);
    const ns = config.configurable?.checkpoint_ns ?? "";
    const id = config.configurable?.checkpoint_id;
    if (typeof id !== "string") throw new Error("缺少分支源 checkpoint ID。");
    return this.locked(thread, async (client) => {
      const result = await client.query<{
        checkpoint_id: string;
        parent_checkpoint_id: string | null;
      }>(
        `WITH RECURSIVE ancestors AS (
          SELECT checkpoint_id,parent_checkpoint_id FROM langgraph.checkpoints WHERE thread_id=$1 AND checkpoint_ns=$2 AND checkpoint_id=$3
          UNION
          SELECT c.checkpoint_id,c.parent_checkpoint_id FROM ancestors a JOIN langgraph.checkpoints c
          ON c.thread_id=$1 AND c.checkpoint_ns=$2 AND c.checkpoint_id=a.parent_checkpoint_id
        ) SELECT checkpoint_id,parent_checkpoint_id FROM ancestors`,
        [thread, ns, id],
      );
      const parents = new Map(
        result.rows.map((row) => [row.checkpoint_id, row.parent_checkpoint_id]),
      );
      const branch: RunnableConfig[] = [];
      let current: string | null = id;
      while (current !== null) {
        const parent = parents.get(current);
        if (parent === undefined)
          throw new Error("原生上下文 checkpoint 或祖先不存在或循环。");
        parents.delete(current);
        branch.push({
          configurable: {
            thread_id: thread,
            checkpoint_ns: ns,
            checkpoint_id: current,
          },
        });
        current = parent;
      }
      return branch.reverse();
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
          `WITH revoked AS (
             UPDATE langgraph.thread_owners o SET status='revoked',revoked_generation=revoked_generation+1,updated_at=now()
             WHERE thread_id=$1 AND status='active' AND NOT EXISTS (
               SELECT 1 FROM langgraph.thread_references r WHERE r.instance_id=o.instance_id AND r.thread_id=o.thread_id
             ) RETURNING instance_id,thread_id
           ) INSERT INTO langgraph.storage_cleanup_jobs(instance_id,target_kind,target_key)
             SELECT instance_id,'thread',thread_id FROM revoked ON CONFLICT DO NOTHING`,
          [threadId],
        );
      },
      true,
    );
  }

  collectGarbage(instanceId: string, options: ContentGcOptions) {
    return this.gcService.collect(instanceId, options);
  }

  getNextVersion(current: number | undefined): number {
    return this.delegate.getNextVersion(current);
  }

  async end(): Promise<void> {
    await Promise.all([this.delegate.end(), this.options.lockPool.end()]);
  }
}
