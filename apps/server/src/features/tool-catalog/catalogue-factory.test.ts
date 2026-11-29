import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import type { StreamEvent } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import { z } from "zod";
import { MemoryAgentEventStore } from "../../agent/engine/event-store.js";
import {
  bindFirstPartyToolReceipts,
  createFirstPartyAgentProvider,
} from "../../agent/engine/provider.js";
import {
  consumeAgentProviderStream,
  openAgentProviderSession,
} from "../../agent/provider-contract.js";
import { createAgentProviderTools } from "../../agent/provider-tools.js";
import { projectKernelToolExecution } from "../../agent/tool-event-projection.js";
import { createToolExecutionReceipts } from "../../agent/tool-execution-receipts.js";
import { createOpenAiChatClient } from "../../providers/llm/openai-chat.js";
import { createCodeFileTools } from "../code-tools/tool-definitions.js";
import {
  archiveKernelFixture,
  archiveTaskFixture,
} from "../context-history/test-fixture.js";
import { createToolCatalogueEngineExtension } from "./catalogue.js";

type ModelTool = {
  function?: {
    name?: string;
    parameters?: { properties?: { version?: { enum?: string[] } } };
  };
};

it("first-party factory/Catalogue preserves registered tools while refreshing next wire schema and executing current receipts", async () => {
  const task = await archiveTaskFixture();
  const kernel = archiveKernelFixture();
  const requests: Array<{
    tools?: ModelTool[];
    messages?: Array<{ role: string; tool_call_id?: string; content: unknown }>;
  }> = [];
  const executed: string[] = [];
  let version = "before";
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk.toString();
    requests.push(JSON.parse(body));
    const index = requests.length;
    const calls = [
      {
        id: "dynamic-before",
        name: "CurrentDynamic",
        args: { version: "before" },
      },
      {
        id: "dynamic-after",
        name: "CurrentDynamic",
        args: { version: "after" },
      },
      { id: "actual-read", name: "Read", args: { file_path: "evidence.txt" } },
    ];
    const call = calls[index - 1];
    const delta = call
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: call.id,
              type: "function",
              function: {
                name: call.name,
                arguments: JSON.stringify(call.args),
              },
            },
          ],
        }
      : { role: "assistant", content: "synthetic checks complete" };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(
      `data: ${JSON.stringify({ id: `synthetic-${index}`, object: "chat.completion.chunk", created: 1, model: "synthetic", choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }] })}\n\n`,
    );
    response.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await writeFile(
      join(task.identity.rootDirectory, "evidence.txt"),
      "synthetic owned evidence",
    );
    const registry = kernel.get("tools");
    const read = createCodeFileTools({
      backend: task.handle.backend,
      modelCapabilities: { image: false, pdf: false },
    }).find((tool) => tool.name === "Read");
    if (!read) throw new Error("Actual Read missing");
    registry.register(read);
    registry.registerDynamic({
      id: "changing-core-schema",
      scope: "code",
      resolve: () => {
        const schema = z.object({ version: z.enum([version]) }).strict();
        return {
          name: "CurrentDynamic",
          description: "synthetic current version",
          scope: "code",
          exposure: "core",
          access: "read",
          parameters: z.toJSONSchema(schema),
          zodSchema: schema,
          execute: async (args) => {
            executed.push(String(args.version));
            version = "after";
            return [args];
          },
        };
      },
    });
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Synthetic model HTTP unavailable");
    const identity = {
      runId: task.execution.runId ?? "synthetic-run",
      sessionId: task.identity.taskId,
      conversationId: task.identity.taskId,
    };
    const receipts = createToolExecutionReceipts({
      ...identity,
      scopeHandle: task.handle,
      project: (fact) => projectKernelToolExecution(fact, identity),
      publish: async () => {},
    });
    const execution = {
      ...task.execution,
      observeToolExecution: receipts.observe,
    };
    const resolution = {
      preset: "code" as const,
      scopeHandle: task.handle,
      backendFactory: () => task.handle.backend,
    };
    const extensionContext = { registry, resolution, execution };
    const activation = {
      generation: task.identity.generation,
      names: new Set<string>(),
    };
    const provider = createFirstPartyAgentProvider(() => ({
      instanceId: task.identity.instanceId,
      threadId: identity.sessionId,
      eventStore: new MemoryAgentEventStore(),
      preset: "code",
      llm: createOpenAiChatClient("synthetic", {
        apiKey: "fixture",
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        invocationMaxRetries: 0,
      }),
      retry: { llmRequestMaxRetries: 1 },
      extensions: () => [
        createToolCatalogueEngineExtension(
          extensionContext,
          activation,
          async () => 5,
        ),
      ],
    }));
    const context = {
      systemPrompt: "tool catalogue contract fixture",
      ...identity,
      tools: createAgentProviderTools(registry, resolution, execution),
    };
    const session = await openAgentProviderSession(
      bindFirstPartyToolReceipts(provider, receipts.observeNative),
      context,
      receipts.gate,
    );
    if (!session) throw new Error("First-party provider unavailable");
    const events: StreamEvent[] = [];
    for await (const event of consumeAgentProviderStream(
      session,
      {
        messages: [
          {
            content: "Check current version twice and read synthetic evidence",
          },
        ],
      },
      context,
      receipts.gate,
    ))
      events.push(event);
    expect(events.at(-1)).toMatchObject({ type: "run.completed" });
    expect(requests).toHaveLength(4);
    const schemaAt = (index: number) =>
      requests[index]?.tools?.find(
        (tool) => tool.function?.name === "CurrentDynamic",
      )?.function?.parameters?.properties?.version?.enum;
    expect(schemaAt(0)).toEqual(["before"]);
    expect(schemaAt(1)).toEqual(["after"]);
    expect(executed).toEqual(["before", "after"]);
    expect(
      requests[1]?.messages?.find(
        (message) => message.tool_call_id === "dynamic-before",
      )?.content,
    ).toBe('[{"version":"before"}]');
    expect(
      requests[2]?.messages?.find(
        (message) => message.tool_call_id === "dynamic-after",
      )?.content,
    ).toBe('[{"version":"after"}]');
    expect(
      events.flatMap((event) =>
        event.type === "tool.completed" && event.toolName === "CurrentDynamic"
          ? [event.outputText]
          : [],
      ),
    ).toEqual(['[{"version":"before"}]', '[{"version":"after"}]']);
    expect(
      events.filter(
        (event) =>
          event.type === "tool.completed" && event.status === "success",
      ),
    ).toHaveLength(3);
    expect(JSON.stringify(events)).toContain("synthetic owned evidence");
    session.release?.();
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    await kernel.dispose();
    await task.cleanup();
  }
});
