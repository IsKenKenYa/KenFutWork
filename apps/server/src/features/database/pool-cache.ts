import { createHash } from "node:crypto";

/**
 * 通用空闲自动回收资源缓存（供数据库驱动连接池与 SSH 跳板机隧道复用）：
 * - 对同键并发 `acquire` 自动单飞去重，避免同时点开多个表或并发查询时重复握手；
 * - 引用计数归零后启动 `idleMs` 空闲定时器（默认 60 秒，`unref()` 不阻塞进程退出）；
 * - 底层连接/隧道异常断开时调用 `invalidate()` 立即移出缓存并释放句柄；
 * - 所有缓存键经 SHA-256 哈希，密码与私钥不明文出现在 Map key 或日志中。
 */

export const DEFAULT_IDLE_RESOURCE_MS = 60_000;

export function hashResourceKey(parts: Record<string, unknown>): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export interface AcquiredResource<T> {
  value: T;
  release(): void;
  invalidate(): void;
}

export interface IdleResourceCache<T> {
  acquire(
    key: string,
    factory: (invalidate: () => void) => Promise<T>,
  ): Promise<AcquiredResource<T>>;
  disposeAll(): Promise<void>;
  size(): number;
}

interface CacheEntry<T> {
  value: T;
  activeCount: number;
  invalidated: boolean;
  disposed: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

export function createIdleResourceCache<T>(options: {
  idleMs?: number;
  onDispose: (value: T) => Promise<void> | void;
}): IdleResourceCache<T> {
  const idleMs = options.idleMs ?? DEFAULT_IDLE_RESOURCE_MS;
  const entries = new Map<string, CacheEntry<T>>();
  const inflight = new Map<string, Promise<CacheEntry<T>>>();

  const clearTimer = (entry: CacheEntry<T>) => {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  };

  const disposeEntry = async (entry: CacheEntry<T>): Promise<void> => {
    if (entry.disposed) return;
    entry.disposed = true;
    clearTimer(entry);
    try {
      await options.onDispose(entry.value);
    } catch {
      // 销毁阶段吞掉远端已断连错误，避免未捕获拒绝
    }
  };

  const invalidateEntry = (key: string, entry: CacheEntry<T>) => {
    entry.invalidated = true;
    clearTimer(entry);
    if (entries.get(key) === entry) {
      entries.delete(key);
    }
    if (entry.activeCount <= 0) {
      void disposeEntry(entry);
    }
  };

  const wrap = (key: string, entry: CacheEntry<T>): AcquiredResource<T> => {
    let released = false;
    return {
      value: entry.value,
      release() {
        if (released) return;
        released = true;
        entry.activeCount = Math.max(0, entry.activeCount - 1);
        if (entry.invalidated) {
          if (entry.activeCount <= 0) {
            void disposeEntry(entry);
          }
          return;
        }
        if (entry.activeCount === 0) {
          clearTimer(entry);
          const timer = setTimeout(() => {
            if (entry.activeCount === 0) {
              if (entries.get(key) === entry) {
                entries.delete(key);
              }
              void disposeEntry(entry);
            }
          }, idleMs);
          timer.unref?.();
          entry.idleTimer = timer;
        }
      },
      invalidate() {
        invalidateEntry(key, entry);
      },
    };
  };

  return {
    async acquire(key, factory) {
      const existing = entries.get(key);
      if (existing && !existing.invalidated && !existing.disposed) {
        clearTimer(existing);
        existing.activeCount += 1;
        return wrap(key, existing);
      }

      let pending = inflight.get(key);
      if (!pending) {
        let invalidatedEarly = false;
        let createdEntry: CacheEntry<T> | null = null;
        const triggerInvalidate = () => {
          invalidatedEarly = true;
          if (createdEntry) {
            invalidateEntry(key, createdEntry);
          }
        };
        pending = factory(triggerInvalidate)
          .then((value) => {
            const entry: CacheEntry<T> = {
              value,
              activeCount: 0,
              invalidated: invalidatedEarly,
              disposed: false,
              idleTimer: null,
            };
            createdEntry = entry;
            if (!invalidatedEarly) {
              entries.set(key, entry);
            }
            return entry;
          })
          .finally(() => {
            if (inflight.get(key) === pending) {
              inflight.delete(key);
            }
          });
        inflight.set(key, pending);
      }

      const entry = await pending;
      entry.activeCount += 1;
      return wrap(key, entry);
    },

    async disposeAll() {
      const snapshot = [...entries.values()];
      entries.clear();
      for (const entry of snapshot) {
        entry.invalidated = true;
      }
      await Promise.all(snapshot.map((entry) => disposeEntry(entry)));
    },

    size() {
      return entries.size;
    },
  };
}
