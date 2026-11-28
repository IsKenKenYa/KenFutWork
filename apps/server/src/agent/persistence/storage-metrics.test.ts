import { expect, it } from "vitest";
import { taskCapacity } from "./storage-metrics.js";

it("容量告警按正文、节点和内联字节总和判定，等于阈值仍未超出", () => {
  const counts = {
    objectCount: 1,
    objectBytes: 100,
    nodeCount: 2,
    nodeLogicalBytes: 50,
  };
  expect(taskCapacity(counts, 10, 160)).toMatchObject({
    logicalBytes: 160,
    overWarning: false,
  });
  expect(taskCapacity(counts, 10, 159)).toMatchObject({
    logicalBytes: 160,
    overWarning: true,
  });
});
