import { describe, expect, it } from "vitest";
import { expiredOrphan } from "./content-gc.js";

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
