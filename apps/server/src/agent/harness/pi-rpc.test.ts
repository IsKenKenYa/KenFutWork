import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@kenfutwork/shared";
import { afterEach, expect, it } from "vitest";
import type {
  AgentProviderContext,
  HarnessContextMessage,
} from "../provider-contract.js";
import { createPiRpcHarnessProvider } from "./pi-rpc.js";

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

async function fakePi(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "kfw-pi-test-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "fake-pi.mjs");
  await writeFile(
    path,
    `const bridge = process.env.KENFUTWORK_PI_BRIDGE_URL;
const secret = process.env.KENFUTWORK_PI_BRIDGE_SECRET;
let buffer = "";
process.stdin.on("data", async (chunk) => {
  buffer += chunk.toString("utf8");
  if (!buffer.includes("\\n")) return;
  const line = buffer.slice(0, buffer.indexOf("\\n"));
  buffer = buffer.slice(buffer.indexOf("\\n") + 1);
  const record = JSON.parse(line);
  if (record.type !== "prompt") return;
  process.stdout.write(JSON.stringify({type:"message_start", message:{role:"assistant", content:[]}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_update", assistantMessageEvent:{type:"text_delta", delta:"hello from pi"}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_end", message:{role:"assistant", content:[{type:"text",text:"hello from pi"}], stopReason:"toolUse"}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"tool_execution_start", toolCallId:"call-1", toolName:"Read", args:{file_path:"a.txt"}}) + "\\n");
  const response = await fetch(bridge, {
    method: "POST",
    headers: {"content-type":"application/json", "x-kenfutwork-harness": secret},
    body: JSON.stringify({name:"Read", args:{file_path:"a.txt"}, toolCallId:"call-1"}),
  });
  const result = await response.json();
  process.stdout.write(JSON.stringify({type:"tool_execution_end", toolCallId:"call-1", toolName:"Read", isError:!result.ok, result:{content:[{type:"text",text:result.ok ? "tool output" : result.error}], details:{}}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_end", message:{role:"assistant", content:[{type:"text",text:"done"}], stopReason:"stop"}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"agent_settled", aborted:false}) + "\\n");
  process.exit(0);
});
`,
  );
  return path;
}

it("Pi RPC 驱动把工具调用回到宿主端口并写入宿主消息事件", async () => {
  const script = await fakePi();
  const provider = createPiRpcHarnessProvider({
    command: process.execPath,
    args: [script],
  });
  const appended: HarnessContextMessage[] = [];
  const executed: Array<{ name: string; args: Record<string, unknown> }> = [];
  const context: AgentProviderContext = {
    systemPrompt: "system",
    runId: "run-1",
    sessionId: "session-1",
    conversationId: "conversation-1",
    tools: {
      catalog: [
        {
          name: "Read",
          description: "Read a file",
          parameters: { type: "object", properties: {} },
        },
      ],
      async execute(name, args) {
        executed.push({ name, args });
        return {
          canonicalOutput: { filePath: "a.txt" },
          modelContent: [{ type: "text", text: "host tool result" }],
        };
      },
    },
    context: {
      async append(message) {
        appended.push(message);
      },
    },
  };
  const session = await provider.open(context);
  cleanups.push(async () => session.release?.());
  const events: StreamEvent[] = [];
  for await (const event of session.stream({
    messages: [{ content: "please read" }],
  }))
    events.push(event);
  expect(events.at(0)?.type).toBe("run.started");
  expect(events.at(-1)?.type).toBe("run.completed");
  expect(events.some((event) => event.type === "message.delta")).toBe(true);
  expect(events.some((event) => event.type === "tool.completed")).toBe(true);
  expect(executed).toEqual([{ name: "Read", args: { file_path: "a.txt" } }]);
  expect(appended.map((message) => message.role)).toEqual([
    "user",
    "assistant",
    "toolResult",
    "assistant",
  ]);
});

it("Pi RPC 注入 systemPrompt、回环 NO_PROXY 并在群聊内容事件透传 sender", async () => {
  const directory = await mkdtemp(join(tmpdir(), "kfw-pi-meta-"));
  cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, "fake-pi-meta.mjs");
  await writeFile(
    script,
    `let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  if (!buffer.includes("\\n")) return;
  const line = buffer.slice(0, buffer.indexOf("\\n"));
  const record = JSON.parse(line);
  if (record.type !== "prompt") return;
  const payload = JSON.stringify({
    hasSystem: String(record.message).includes("你是群聊成员 Pi"),
    noProxy: process.env.NO_PROXY || "",
  });
  process.stdout.write(JSON.stringify({type:"message_start", message:{role:"assistant", content:[]}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_update", assistantMessageEvent:{type:"thinking_delta", delta:"正在思考"}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_update", assistantMessageEvent:{type:"text_delta", delta:payload}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"message_end", message:{role:"assistant", content:[{type:"text",text:payload}], stopReason:"stop"}}) + "\\n");
  process.stdout.write(JSON.stringify({type:"agent_settled", aborted:false}) + "\\n");
  process.exit(0);
});
`,
  );
  const provider = createPiRpcHarnessProvider({
    command: process.execPath,
    args: [script],
  });
  const sender = {
    agentRef: "pi-rpc",
    displayName: "Pi",
    iconKind: "pi" as const,
  };
  const session = await provider.open({
    systemPrompt: "你是群聊成员 Pi",
    runId: "run-pi-2",
    sessionId: "session-pi-2",
    conversationId: "conv-pi-2",
    sender,
    tools: { catalog: [], execute: async () => ({}) },
  });
  cleanups.push(async () => session.release?.());
  const events: StreamEvent[] = [];
  for await (const event of session.stream({
    messages: [{ content: "hi" }],
  })) {
    events.push(event);
  }
  const thinking = events.find((e) => e.type === "thinking.delta");
  const text = events.find((e) => e.type === "message.delta");
  const done = events.at(-1);
  expect(
    thinking && "sender" in thinking ? thinking.sender : undefined,
  ).toEqual(sender);
  expect(text && "sender" in text ? text.sender : undefined).toEqual(sender);
  const parsed = JSON.parse(
    text && text.type === "message.delta" ? text.delta : "{}",
  ) as { hasSystem: boolean; noProxy: string };
  expect(parsed.hasSystem).toBe(true);
  expect(parsed.noProxy).toContain("127.0.0.1");
  expect(done?.type).toBe("run.completed");
  expect("sender" in (done ?? {})).toBe(false);
});
