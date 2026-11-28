import { PostgresStore } from "@langchain/langgraph-checkpoint-postgres/store";
import pg from "pg";

import { LANGGRAPH_PERSISTENCE_SCHEMA } from "./supabase-checkpointer.js";

/**
 * Default pool size for the store connection pool.
 * Kept low to avoid exhausting Supabase Supavisor connection limits.
 */
const DEFAULT_POOL_MAX = 3;

export async function createSupabaseStore(options: {
  connectionString: string;
  poolMax?: number;
}) {
  const pool = new pg.Pool({
    connectionString: options.connectionString,
    max: 1,
  });
  let migrated = false;
  try {
    const tables = await pool.query<{ ready: boolean }>(
      "SELECT to_regclass('langgraph.store') IS NOT NULL AND to_regclass('langgraph.store_migrations') IS NOT NULL AS ready",
    );
    if (tables.rows[0]?.ready) {
      const versions = await pool.query<{ v: number }>(
        "SELECT v FROM langgraph.store_migrations ORDER BY v",
      );
      migrated = versions.rows.map(({ v }) => v).join(",") === "0,1,2,3";
    }
  } finally {
    await pool.end();
  }
  const store = new PostgresStore({
    connectionOptions: {
      connectionString: options.connectionString,
      max: options.poolMax ?? DEFAULT_POOL_MAX,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    },
    schema: LANGGRAPH_PERSISTENCE_SCHEMA,
    ensureTables: !migrated,
  });
  try {
    if (!migrated) await store.setup();
    return store;
  } catch (error) {
    await store.stop();
    throw error;
  }
}
