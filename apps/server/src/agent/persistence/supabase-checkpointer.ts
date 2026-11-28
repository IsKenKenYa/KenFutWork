import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import pg from "pg";
import type { BlobStore } from "../../features/blob/types.js";
import {
  ContentCheckpointer,
  type ContentScope,
} from "./content-checkpointer.js";

export const LANGGRAPH_PERSISTENCE_SCHEMA = "langgraph";

/**
 * Default pool size for the checkpointer connection pool.
 * Kept low to avoid exhausting Supabase Supavisor connection limits
 * when multiple pools (checkpointer + store + pgmq) coexist.
 */
const DEFAULT_POOL_MAX = 3;

export type ContentPersistenceOptions = {
  blob: BlobStore;
  resolveScope: () => Promise<ContentScope>;
  readThreshold: (scope: ContentScope) => Promise<number>;
};

export async function createSupabaseCheckpointer(options: {
  connectionString: string;
  poolMax?: number;
  content?: ContentPersistenceOptions;
}) {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: options.poolMax ?? DEFAULT_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  });

  // Prevent pool-level errors from crashing the process
  pool.on("error", (err) => {
    console.error(
      "[checkpointer-pool] Unexpected error on idle client:",
      err.message,
    );
  });

  const checkpointer = new PostgresSaver(pool, undefined, {
    schema: LANGGRAPH_PERSISTENCE_SCHEMA,
  });
  try {
    const tables = await pool.query<{ ready: boolean }>(
      `SELECT to_regclass('langgraph.checkpoint_migrations') IS NOT NULL
        AND to_regclass('langgraph.checkpoints') IS NOT NULL
        AND to_regclass('langgraph.checkpoint_blobs') IS NOT NULL
        AND to_regclass('langgraph.checkpoint_writes') IS NOT NULL AS ready`,
    );
    const versions = tables.rows[0]?.ready
      ? await pool.query<{ v: number }>(
          "SELECT v FROM langgraph.checkpoint_migrations ORDER BY v",
        )
      : undefined;
    if (options.content) {
      if (versions?.rows.map(({ v }) => v).join(",") !== "0,1,2,3,4")
        throw new Error(
          "LangGraph checkpoint schema 版本不匹配，请执行数据库迁移。",
        );
      await pool.query(
        "SELECT 1 FROM langgraph.content_objects,langgraph.value_nodes,langgraph.value_node_edges,langgraph.thread_owners,langgraph.checkpoint_storage_roots,langgraph.thread_references,langgraph.storage_cleanup_jobs LIMIT 0",
      );
      const lockPool = new pg.Pool({
        connectionString: options.connectionString,
        max: options.poolMax ?? DEFAULT_POOL_MAX,
      });
      lockPool.on("error", (error) =>
        console.error("[checkpointer-lock]", error.message),
      );
      return new ContentCheckpointer({ ...options.content, pool, lockPool });
    }
    if (versions?.rows.map(({ v }) => v).join(",") !== "0,1,2,3,4")
      await checkpointer.setup();
    return checkpointer;
  } catch (error) {
    await checkpointer.end();
    throw error;
  }
}
