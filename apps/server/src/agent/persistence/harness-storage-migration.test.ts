import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { describe, expect, it } from "vitest";
import {
  assertMigrationReplay,
  migrationKey,
  parseHarnessStorageArgs,
  uniqueThreadOwner,
} from "./harness-storage-migration.js";

describe("Harness 维护命令", () => {
  it("稳定键区分表、namespace 和物理主键", () => {
    const key = migrationKey(["blob", "thread", "ns", "messages", "1"]);
    expect(key).toBe(migrationKey(["blob", "thread", "ns", "messages", "1"]));
    expect(key).not.toBe(migrationKey(["blob", "thread", "", "messages", "1"]));
    expect(key).not.toBe(
      migrationKey(["write", "thread", "ns", "messages", "1"]),
    );
    expect(() =>
      assertMigrationReplay(key, Buffer.from("same"), Buffer.from("same")),
    ).not.toThrow();
    expect(() =>
      assertMigrationReplay(key, Buffer.from("changed"), Buffer.from("same")),
    ).toThrow("冲突");
  });

  it("仅接受唯一业务归属且保护撤销 thread", () => {
    const reference = {
      thread_id: "thread",
      instance_id: "instance",
      root_task_id: "task",
      ref_kind: "chat",
      ref_id: "chat",
    };
    expect(uniqueThreadOwner([])).toBeUndefined();
    expect(
      uniqueThreadOwner([reference, { ...reference, instance_id: "other" }]),
    ).toBeUndefined();
    expect(
      uniqueThreadOwner([reference, { ...reference, root_task_id: "other" }]),
    ).toBeUndefined();
    expect(
      uniqueThreadOwner([reference], {
        ...reference,
        status: "revoked",
        cleanup: true,
      }),
    ).toBeUndefined();
    expect(
      uniqueThreadOwner([
        reference,
        { ...reference, ref_kind: "task", ref_id: "task" },
      ]),
    ).toEqual({ instanceId: "instance", rootTaskId: "task" });
  });

  it("验证维护参数且只允许显式回收", () => {
    expect(
      parseHarnessStorageArgs(["convert", "--blob-dir", "/isolated/blobs"]),
    ).toEqual({
      operation: "convert",
      blobDir: "/isolated/blobs",
      batchSize: AGENT_GOVERNANCE_DEFAULTS.harnessGcBatchSize,
      reclaim: false,
    });
    expect(
      parseHarnessStorageArgs([
        "convert",
        "--blob-dir",
        "/isolated/blobs",
        "--batch-size",
        "8",
        "--reclaim",
      ]).reclaim,
    ).toBe(true);
    for (const args of [
      [],
      ["inspect"],
      ["verify", "--blob-dir", "relative"],
      ["inspect", "--blob-dir", "/isolated", "--reclaim"],
      ["convert", "--blob-dir", "/isolated", "--batch-size", "0"],
      ["convert", "--blob-dir", "/isolated", "--batch-size", "1.5"],
      ["convert", "--blob-dir", "/isolated", "--batch-size", "999999"],
      ["convert", "--blob-dir", "/isolated", "--reclaim", "--reclaim"],
    ])
      expect(() => parseHarnessStorageArgs(args)).toThrow();
  });
});
