import { AsyncLocalStorage } from "node:async_hooks";
import type pg from "pg";

const heldLock = new AsyncLocalStorage<{
  instanceId: string;
  exclusive: boolean;
  client?: pg.PoolClient;
  signal: AbortSignal;
}>();

/**
 * 声明当前异步上下文已在外部事务连接（如 `persistence.transaction` 的
 * `pg_advisory_xact_lock_shared`）中持有 `harness-instance:<instanceId>` 共享咨询锁。
 * 供内层 `withSharedLock` 可重入复用，避免再从 `lockPool` 跨池申请锁造成锁顺序倒置死锁。
 */
export function runWithHeldSharedHarnessLock<T>(
  instanceId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const held = heldLock.getStore();
  if (held?.instanceId === instanceId) {
    return operation();
  }
  const abortController = new AbortController();
  return heldLock.run(
    { instanceId, exclusive: false, signal: abortController.signal },
    operation,
  );
}

export function currentHarnessInstanceLockSignal(
  instanceId: string,
): AbortSignal | undefined {
  const held = heldLock.getStore();
  return held?.instanceId === instanceId ? held.signal : undefined;
}

/** 在执行不可逆文件删除前，确认当前会话连接仍存活且锁未断开。 */
export async function assertHarnessInstanceLockAlive(
  client: pg.PoolClient,
  instanceId: string,
): Promise<void> {
  const signal = currentHarnessInstanceLockSignal(instanceId);
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("Harness 回收锁连接已断开。");
  }
  await client.query("SELECT 1");
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new Error("Harness 回收锁连接已断开。");
  }
}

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
    if (held.signal.aborted)
      throw held.signal.reason instanceof Error
        ? held.signal.reason
        : new Error("Harness 回收锁连接已断开。");
    if (!held.client) {
      if (exclusive || operation.length > 0)
        throw new Error(
          "外层事务共享锁未绑定独立锁连接，禁止在内层消费锁连接。",
        );
      return (operation as () => Promise<T>)();
    }
    return operation(held.client);
  }
  const client = await pool.connect();
  const key = `harness-instance:${instanceId}`;
  const suffix = exclusive ? "" : "_shared";
  const abortController = new AbortController();
  let failed = false;
  const onDisconnect = () => {
    failed = true;
    if (!abortController.signal.aborted) {
      abortController.abort(new Error("Harness 回收锁连接已断开。"));
    }
  };
  client.on("error", onDisconnect);
  client.on("end", onDisconnect);
  try {
    await client.query(
      `SELECT pg_advisory_lock${suffix}(hashtextextended($1,0))`,
      [key],
    );
    const result = await heldLock.run(
      { instanceId, exclusive, client, signal: abortController.signal },
      () => operation(client),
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
      client.off("error", onDisconnect);
      client.off("end", onDisconnect);
      client.release(failed);
    }
  }
}
