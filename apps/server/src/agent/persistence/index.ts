import pg from "pg";
import type { ServerEnv } from "../../config/env.js";
import type { BlobStore } from "../../features/blob/types.js";
import { createResourceDisposer } from "../../kernel/disposal.js";
import {
  type AgentEventStore,
  MemoryAgentEventStore,
  PgAgentEventStore,
} from "../engine/event-store.js";
import { ContentGc, type ContentGcOptions } from "./content-gc.js";
import { ContentStorage } from "./content-storage.js";
import {
  type AgentKvStore,
  createMemoryKvStore,
  createPgKvStore,
} from "./kv-store.js";

export interface AgentPersistenceService {
  eventStoreFor(instanceId: string): Promise<AgentEventStore>;
  contentStore: ContentStorage | null;
  gc: ContentGc | null;
  kvStore: AgentKvStore;
  ready(): Promise<void>;
  dispose(): Promise<void>;
}

export async function requireContentStore(service: AgentPersistenceService) {
  await service.ready();
  if (!service.contentStore) throw new Error("Harness 内容库未装配。");
  return service.contentStore;
}

export async function collectHarnessGarbage(
  service: AgentPersistenceService,
  instanceId: string,
  options: ContentGcOptions,
) {
  await service.ready();
  return service.gc?.collect(instanceId, options);
}

export function createAgentPersistenceService(
  env: Pick<ServerEnv, "databaseUrl">,
  options?: {
    blob: BlobStore;
    readThreshold?: (instanceId: string) => Promise<number>;
  },
): AgentPersistenceService {
  let closed = false;
  const assertOpen = () => {
    if (closed) throw new Error("Agent持久化服务已关闭");
  };
  if (!env.databaseUrl) {
    const stores = new Map<string, MemoryAgentEventStore>();
    return {
      async eventStoreFor(instanceId) {
        assertOpen();
        let store = stores.get(instanceId);
        if (!store) {
          store = new MemoryAgentEventStore();
          stores.set(instanceId, store);
        }
        return store;
      },
      contentStore: null,
      gc: null,
      kvStore: createMemoryKvStore(),
      async ready() {
        assertOpen();
      },
      async dispose() {
        closed = true;
        stores.clear();
      },
    };
  }
  if (!options) throw new Error("数据库 Agent 持久化必须装配内容库。");
  const poolOptions = {
    connectionString: env.databaseUrl,
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    options: "-c lock_timeout=30000",
  };
  const pool = new pg.Pool(poolOptions);
  const lockPool = new pg.Pool(poolOptions);
  for (const connectionPool of [pool, lockPool])
    connectionPool.on("error", (err) =>
      console.error("[agent-persistence]", err.message),
    );
  let initialized: Promise<void> | undefined;
  async function ready() {
    assertOpen();
    // Migrations are exclusively applied by the deployment role, never the runtime.
    initialized ??= pool
      .query(
        `SELECT 1 FROM public.agent_session_events,public.agent_session_branches,public.agent_event_content_refs,langgraph.store,langgraph.content_objects,langgraph.value_nodes,langgraph.value_node_edges,langgraph.thread_owners,langgraph.thread_references,langgraph.checkpoint_storage_roots,langgraph.storage_cleanup_jobs,langgraph.snapshot_references LIMIT 0`,
      )
      .then(() => {})
      .catch((error: unknown) => {
        initialized = undefined;
        throw error;
      });
    await initialized;
    assertOpen();
  }
  const contentStore = new ContentStorage(pool, options.blob, lockPool);
  const gc = new ContentGc({
    pool,
    lockPool,
    blob: options.blob,
    async deleteThread(threadId) {
      // Reap historical SDK rows from earlier deployments as well as first-party events.
      const connection = await pool.connect();
      try {
        await connection.query("BEGIN");
        await connection.query(
          "DELETE FROM langgraph.checkpoint_writes WHERE thread_id=$1",
          [threadId],
        );
        await connection.query(
          "DELETE FROM langgraph.checkpoint_blobs WHERE thread_id=$1",
          [threadId],
        );
        await connection.query(
          "DELETE FROM langgraph.checkpoints WHERE thread_id=$1",
          [threadId],
        );
        await connection.query("COMMIT");
      } catch (err) {
        await connection.query("ROLLBACK");
        throw err;
      } finally {
        connection.release();
      }
    },
  });
  const dispose = createResourceDisposer([
    () => pool.end(),
    () => lockPool.end(),
  ]);
  return {
    ready,
    async eventStoreFor(instanceId) {
      await ready();
      return new PgAgentEventStore(
        pool,
        contentStore,
        instanceId,
        await options.readThreshold?.(instanceId),
      );
    },
    contentStore,
    gc,
    kvStore: createPgKvStore(pool, ready),
    async dispose() {
      closed = true;
      await dispose();
    },
  };
}
