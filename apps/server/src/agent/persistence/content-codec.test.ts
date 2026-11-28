import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { DeltaSnapshot, MemorySaver } from "@langchain/langgraph-checkpoint";
import pg from "pg";
import { expect, it } from "vitest";
import { createLocalFsBlobStore } from "../../features/blob/providers/local-fs.js";
import { ContentCodec } from "./content-codec.js";
import { ContentStorage } from "./content-storage.js";

it("小状态与历史原生格式保留 SDK 序列化类型及普通引用形状", async () => {
  const pool = new pg.Pool();
  const blob = createLocalFsBlobStore({
    rootDir: ".scratch",
    signingSecret: "test",
    publicBaseUrl: "http://localhost",
  });
  const codec = new ContentCodec(new ContentStorage(pool, blob));
  const native = new MemorySaver().serde;
  try {
    const values = [
      new HumanMessage("汉字😀\ud800"),
      new AIMessage({
        content: "answer",
        tool_calls: [{ id: "call", name: "tool", args: { a: 1 } }],
      }),
      new ToolMessage({
        content: "result",
        tool_call_id: "call",
        artifact: { a: new Map([["entry", 1]]) },
      }),
      new Set(["x", "y"]),
      new Map([["x", undefined]]),
      new DeltaSnapshot([1, 2]),
      undefined,
      {
        type: "kfw-value-v1",
        data: "deadbeef",
        kfw_extra: { type: "json", data: "abcd" },
      },
      new Uint8Array([0, 1, 255]),
    ];
    for (const value of values) {
      const [type, bytes] = await codec.encode("instance", value, 65_536);
      expect(await codec.decode("instance", type, bytes)).toEqual(
        await native.loadsTyped(...(await native.dumpsTyped(value))),
      );
    }
    await expect(
      codec.decode("instance", "kfw-value-v1", new Uint8Array([1])),
    ).rejects.toThrow("摘要");
    await expect(
      codec.decode("instance", "kfw-value-v2", new Uint8Array()),
    ).rejects.toThrow();
  } finally {
    await pool.end();
  }
});
