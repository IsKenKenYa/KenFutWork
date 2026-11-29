import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { createSnapshotUriRebinder } from "../../agent/snapshot-uri-rebinder.js";

it("原生分支只重绑定源 Task 的截图 URI，保留模型原图并收集去重别名", () => {
  const sourceTaskId = randomUUID();
  const targetTaskId = randomUUID();
  const digest = "a".repeat(64);
  const uri = `/api/computer-use/snapshots?taskId=${sourceTaskId}&digest=${digest}`;
  const otherUri = `/api/computer-use/snapshots?taskId=${randomUUID()}&digest=${digest}`;
  const targetUri = uri.replace(sourceTaskId, targetTaskId);
  const original = {
    role: "toolResult",
    toolCallId: "call",
    name: "screenshot",
    content: [{ type: "image", mimeType: "image/png", data: "AQID" }],
    display: {
      kind: "cua",
      media: [{ artifactUri: uri }, { artifactUri: otherUri }],
    },
    canonicalOutput: {
      content: [{ type: "text", text: `[Attached image/png: ${uri}]` }],
    },
  };
  const rebinder = createSnapshotUriRebinder(sourceTaskId, targetTaskId);
  const mapped = rebinder.value(original);
  expect(mapped.content).toEqual(original.content);
  expect(mapped.canonicalOutput).toEqual({
    content: [{ type: "text", text: `[Attached image/png: ${targetUri}]` }],
  });
  expect(mapped.display).toEqual({
    kind: "cua",
    media: [{ artifactUri: targetUri }, { artifactUri: otherUri }],
  });
  expect([...rebinder.snapshotIds]).toEqual([digest]);
});
