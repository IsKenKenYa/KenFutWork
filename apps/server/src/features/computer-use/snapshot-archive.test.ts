import { randomUUID } from "node:crypto";
import { ToolMessage } from "@langchain/core/messages";
import { expect, it } from "vitest";
import { createNativeContextResourceRebinder } from "../../agent/native-context-resources.js";

it("原生分支只重绑定源 Task 的截图 URI，保留模型原图并收集去重别名", () => {
  const sourceTaskId = randomUUID();
  const targetTaskId = randomUUID();
  const digest = "a".repeat(64);
  const uri = `/api/computer-use/snapshots?taskId=${sourceTaskId}&digest=${digest}`;
  const otherUri = `/api/computer-use/snapshots?taskId=${randomUUID()}&digest=${digest}`;
  const targetUri = uri.replace(sourceTaskId, targetTaskId);
  const original = new ToolMessage({
    tool_call_id: "call",
    content: [
      {
        type: "image",
        source_type: "base64",
        mime_type: "image/png",
        data: "AQID",
      },
    ],
    artifact: {
      canonicalOutput: {
        content: [{ type: "text", text: `[Attached image/png: ${uri}]` }],
      },
      display: {
        kind: "cua",
        media: [{ artifactUri: uri }, { artifactUri: otherUri }],
      },
    },
  });
  const rebinder = createNativeContextResourceRebinder([], undefined, {
    sourceTaskId,
    targetTaskId,
  });
  const [mapped] = rebinder.channel("messages", [original]) as ToolMessage[];
  expect(mapped?.content).toEqual(original.content);
  expect(mapped?.artifact).toEqual({
    canonicalOutput: {
      content: [{ type: "text", text: `[Attached image/png: ${targetUri}]` }],
    },
    display: {
      kind: "cua",
      media: [{ artifactUri: targetUri }, { artifactUri: otherUri }],
    },
  });
  expect([...rebinder.snapshotIds!]).toEqual([digest]);
});
