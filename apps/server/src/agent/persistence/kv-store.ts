import type pg from "pg";

export interface KvItem {
  key: string;
  value: Record<string, unknown>;
}

/** The exact namespace used by the existing project memory and skill files. */
export interface AgentKvStore {
  get(namespace: readonly string[], key: string): Promise<KvItem | null>;
  put(
    namespace: readonly string[],
    key: string,
    value: Record<string, unknown>,
  ): Promise<void>;
  delete(namespace: readonly string[], key: string): Promise<void>;
  search(
    namespace: readonly string[],
    page: { limit: number; offset: number },
  ): Promise<KvItem[]>;
}

export function createMemoryKvStore(): AgentKvStore {
  const namespaces = new Map<string, Map<string, KvItem>>();
  const entries = (namespace: readonly string[]) => {
    const path = namespace.join(":");
    let values = namespaces.get(path);
    if (!values) {
      values = new Map();
      namespaces.set(path, values);
    }
    return values;
  };
  return {
    async get(namespace, key) {
      return structuredClone(entries(namespace).get(key) ?? null);
    },
    async put(namespace, key, value) {
      entries(namespace).set(key, structuredClone({ key, value }));
    },
    async delete(namespace, key) {
      entries(namespace).delete(key);
    },
    async search(namespace, { limit, offset }) {
      return structuredClone(
        [...entries(namespace).values()]
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
          .slice(offset, offset + limit),
      );
    },
  };
}

/** Keep the deployed namespace encoding and TTL semantics without the SDK. */
export function createPgKvStore(
  pool: pg.Pool,
  ready: () => Promise<void>,
): AgentKvStore {
  return {
    async get(namespace, key) {
      await ready();
      const { rows } = await pool.query<KvItem>(
        "SELECT key,value FROM langgraph.store WHERE namespace_path=$1 AND key=$2 AND (expires_at IS NULL OR expires_at>now())",
        [namespace.join(":"), key],
      );
      return rows[0] ?? null;
    },
    async put(namespace, key, value) {
      await ready();
      await pool.query(
        "INSERT INTO langgraph.store(namespace_path,key,value) VALUES ($1,$2,$3::jsonb) ON CONFLICT(namespace_path,key) DO UPDATE SET value=excluded.value,expires_at=NULL",
        [namespace.join(":"), key, JSON.stringify(value)],
      );
    },
    async delete(namespace, key) {
      await ready();
      await pool.query(
        "DELETE FROM langgraph.store WHERE namespace_path=$1 AND key=$2",
        [namespace.join(":"), key],
      );
    },
    async search(namespace, { limit, offset }) {
      await ready();
      const { rows } = await pool.query<KvItem>(
        "SELECT key,value FROM langgraph.store WHERE namespace_path=$1 AND (expires_at IS NULL OR expires_at>now()) ORDER BY key LIMIT $2 OFFSET $3",
        [namespace.join(":"), limit, offset],
      );
      return rows;
    },
  };
}
