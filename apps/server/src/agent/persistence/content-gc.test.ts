import { EventEmitter } from "node:events";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import type { BlobStore } from "../../features/blob/types.js";
import { ContentGc, expiredOrphan } from "./content-gc.js";

describe("Harness 孤儿文件等待时间", () => {
  const now = 120_000;
  const grace = 60_000;
  const digest = "a".repeat(64);
  const temporary = ".00000000-0000-0000-0000-000000000000.pending";
  for (const name of [digest, temporary]) {
    it(`只清理超过等待时间的 ${name}`, () => {
      expect(expiredOrphan(name, now - grace + 1, now, grace)).toBe(false);
      expect(expiredOrphan(name, now - grace, now, grace)).toBe(true);
      expect(expiredOrphan(name, now - grace - 1, now, grace)).toBe(true);
    });
  }
  it("保留其他格式与未知来源文件", () => {
    for (const name of [
      "legacy.png",
      "file.pending",
      `../${digest}`,
      "a".repeat(63),
    ])
      expect(expiredOrphan(name, 0, now, grace)).toBe(false);
  });
});

describe("ContentGc 锁安全与失败不阻塞回归", () => {
  const instanceId = "00000000-0000-0000-0000-000000000001";
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);

  function createFakeLockPool(
    queryImpl: (
      sql: string,
      params?: unknown[],
    ) => Promise<{ rows: unknown[]; rowCount: number }>,
  ) {
    const emitter = new EventEmitter();
    const client = Object.assign(emitter, {
      query: vi.fn(queryImpl),
      release: vi.fn(),
    });
    const pool = {
      connect: vi.fn(async () => client),
      query: vi.fn(queryImpl),
    };
    return { pool: pool as unknown as pg.Pool, client };
  }

  function createFakeBlob(
    removeImpl: (paths: readonly string[]) => Promise<void>,
  ) {
    const provider = {
      upload: vi.fn(async () => {}),
      download: vi.fn(async () => new Uint8Array()),
      copy: vi.fn(async () => {}),
      remove: vi.fn(removeImpl),
      async *listFiles() {},
      fileModifiedAt: vi.fn(async () => undefined),
    };
    return {
      bucket: () => provider,
      resolveNamespace: () => ({
        bucket: "harness-content",
        namespace: "harness-content",
        publicRead: false,
        provider,
      }),
      registerNamespace: vi.fn(),
    } as unknown as BlobStore;
  }

  it("汇报仅事件删除的批次且可达根包含 preparation_head_event_id", async () => {
    const seenSql: string[] = [];
    const { pool } = createFakeLockPool(async (sql) => {
      seenSql.push(sql);
      return {
        rows: [],
        rowCount: sql.includes("DELETE FROM public.agent_session_events")
          ? 3
          : 0,
      };
    });
    const gc = new ContentGc({
      pool,
      lockPool: pool,
      blob: createFakeBlob(async () => {}),
      deleteThread: async () => {},
    });
    expect(
      await gc.collect(instanceId, {
        harnessOrphanGraceMs: 60_000,
        harnessGcBatchSize: 3,
      }),
    ).toEqual({ threads: 0, nodes: 0, objects: 0, orphans: 0, events: 3 });
    const eventGcSql = seenSql.find((sql) =>
      sql.includes("DELETE FROM public.agent_session_events"),
    );
    expect(eventGcSql).toContain("preparation_head_event_id");
  });

  it("锁连接断开时立即中止对象物理删除，绝不删除可能被复活的文件", async () => {
    const removed: string[] = [];
    const { pool, client } = createFakeLockPool(async (sql) => {
      if (sql.includes("FROM marked")) {
        client.emit("error", new Error("connection lost"));
        return { rows: [{ hash: hashA }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const gc = new ContentGc({
      pool,
      lockPool: pool,
      blob: createFakeBlob(async (paths) => {
        removed.push(...paths);
      }),
      deleteThread: vi.fn(async () => {}),
    });

    await expect(
      gc.collect(instanceId, {
        harnessOrphanGraceMs: 60_000,
        harnessGcBatchSize: 16,
      }),
    ).rejects.toThrow("Harness 回收锁连接已断开");
    expect(removed).toEqual([]);
  });

  it("单个对象删除失败只记录失败状态，不阻塞同批后续对象清理", async () => {
    const removed: string[] = [];
    const failedKeys: string[] = [];
    const { pool } = createFakeLockPool(async (sql, params) => {
      if (sql.includes("FROM marked")) {
        return { rows: [{ hash: hashA }, { hash: hashB }], rowCount: 2 };
      }
      if (sql.includes("AS ok")) {
        return { rows: [{ ok: true }], rowCount: 1 };
      }
      if (sql.includes("SET status='failed'")) {
        failedKeys.push(String(params?.[2] ?? ""));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    });
    const gc = new ContentGc({
      pool,
      lockPool: pool,
      blob: createFakeBlob(async (paths) => {
        if (paths[0]?.endsWith(hashA)) throw new Error("EACCES");
        removed.push(...paths);
      }),
      deleteThread: vi.fn(async () => {}),
    });

    await expect(
      gc.collect(instanceId, {
        harnessOrphanGraceMs: 60_000,
        harnessGcBatchSize: 16,
      }),
    ).rejects.toThrow("EACCES");
    expect(failedKeys).toEqual([hashA]);
    expect(removed).toEqual([`${instanceId}/harness-content/${hashB}`]);
  });
});
