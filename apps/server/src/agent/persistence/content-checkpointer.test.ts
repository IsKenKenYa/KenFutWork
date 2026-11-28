import { MemorySaver } from "@langchain/langgraph-checkpoint";
import pg from "pg";
import { expect, it } from "vitest";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { ContentCheckpointer } from "./content-checkpointer.js";

it("沿用 SDK 版本生成并在缺少可信 thread ID 时立即拒绝", async () => {
  const saver = new ContentCheckpointer({
    pool: new pg.Pool(),
    lockPool: new pg.Pool(),
    blob: createLocalFsBlobStore({
      rootDir: ".scratch",
      signingSecret: "test",
      publicBaseUrl: "http://localhost",
    }),
    resolveScope: async () => ({ instanceId: "instance" }),
    readThreshold: async () => 65_536,
  });
  try {
    expect(saver.getNextVersion(undefined)).toBe(
      new MemorySaver().getNextVersion(undefined),
    );
    expect(saver.getNextVersion(3)).toBe(new MemorySaver().getNextVersion(3));
    await expect(saver.getTuple({ configurable: {} })).rejects.toThrow(
      "thread ID",
    );
  } finally {
    await saver.end();
  }
});
