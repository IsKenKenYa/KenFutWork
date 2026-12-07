import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  runWithHeldSharedHarnessLock,
  withHarnessInstanceLock,
} from "./content-lock.js";

describe("content-lock 重入与锁升级保护", () => {
  const instanceId = "00000000-0000-0000-0000-000000000001";

  it("外层持有事务共享锁时，无参共享重入不访问 lockPool", async () => {
    const connect = vi.fn();
    const fakePool = { connect } as unknown as pg.Pool;

    const result = await runWithHeldSharedHarnessLock(instanceId, () =>
      withHarnessInstanceLock(fakePool, instanceId, false, async () => "ok"),
    );

    expect(result).toBe("ok");
    expect(connect).not.toHaveBeenCalled();
  });

  it("外层持有事务共享锁时，内层请求排他锁直接拒绝防止死锁", async () => {
    const connect = vi.fn();
    const fakePool = { connect } as unknown as pg.Pool;

    await expect(
      runWithHeldSharedHarnessLock(instanceId, () =>
        withHarnessInstanceLock(fakePool, instanceId, true, async () => "bad"),
      ),
    ).rejects.toThrow("不能提升 Harness 回收锁");
    expect(connect).not.toHaveBeenCalled();
  });

  it("外层事务共享锁未绑定独立锁连接时，内层显式消费 client 必须抛错", async () => {
    const connect = vi.fn();
    const fakePool = { connect } as unknown as pg.Pool;

    await expect(
      runWithHeldSharedHarnessLock(instanceId, () =>
        withHarnessInstanceLock(
          fakePool,
          instanceId,
          false,
          async (_client) => "bad",
        ),
      ),
    ).rejects.toThrow("未绑定独立锁连接");
    expect(connect).not.toHaveBeenCalled();
  });
});
