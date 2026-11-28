import { AsyncLocalStorage } from "node:async_hooks";
import type pg from "pg";

const heldLock = new AsyncLocalStorage<{
  instanceId: string;
  exclusive: boolean;
  client: pg.PoolClient;
}>();

/** 使用独立控制连接，覆盖 SDK 事务、根引用发布及文件 I/O。 */
export async function withHarnessInstanceLock<T>(
  pool: pg.Pool,
  instanceId: string,
  exclusive: boolean,
  operation: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const held = heldLock.getStore();
  if (held?.instanceId === instanceId) {
    if (exclusive && !held.exclusive)
      throw new Error("不能提升 Harness 回收锁。");
    return operation(held.client);
  }
  const client = await pool.connect();
  const key = `harness-instance:${instanceId}`;
  const suffix = exclusive ? "" : "_shared";
  let failed = false;
  const onError = () => {
    failed = true;
  };
  client.on("error", onError);
  try {
    await client.query(
      `SELECT pg_advisory_lock${suffix}(hashtextextended($1,0))`,
      [key],
    );
    const result = await heldLock.run({ instanceId, exclusive, client }, () =>
      operation(client),
    );
    await client.query("SELECT 1");
    if (failed) throw new Error("Harness 回收锁连接已断开。");
    return result;
  } finally {
    try {
      if (!failed)
        await client.query(
          `SELECT pg_advisory_unlock${suffix}(hashtextextended($1,0))`,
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
