import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MemoryAgentEventStore } from "../../agent/engine/event-store.js";
import { runEngineTurn } from "../../agent/engine/loop.js";
import { providerHostTools } from "../../agent/engine/provider-events.js";
import {
  assistantToolCalls,
  fixtureLlm,
  isAssistantMessage,
} from "../../agent/llm-test-fixture.js";
import { createAgentProviderTools } from "../../agent/provider-tools.js";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import {
  AgentRunEventBus,
  SystemPromptRegistryImpl,
  ToolRegistryImpl,
} from "../../kernel/context.js";
import type { LlmRequest, LlmToolCall } from "../../providers/llm/types.js";
import { executionScopePromptSection } from "../execution/prompt.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { createPermissionService } from "../permissions/permission-service.js";
import { createToolCatalogueEngineExtension } from "./catalogue.js";

it("第一方跨Run复用deferred激活并在授权代际变化后撤销", async () => {
  const directory = await realpath(
    await mkdtemp(join(tmpdir(), "kfw-catalog-engine-")),
  );
  try {
    const scope = {
      instanceId: "00000000-0000-4000-8000-000000000001",
      projectId: "00000000-0000-4000-8000-000000000002",
      taskId: "00000000-0000-4000-8000-000000000003",
      generation: 1,
      rootDirectory: directory,
      additionalDirectories: [],
      sandboxMode: "workspace-write" as const,
    };
    const actor = { instanceId: scope.instanceId, accessClientId: null };
    const scopes = createExecutionScopes({
      repository: {
        load: async () => ({
          preset: "code",
          scope: structuredClone(scope),
          state: "ready",
          branchGeneration: 1,
        }),
      },
      localInstance: createRuntimeTestInstance(scope.instanceId),
    });
    const handle = await scopes.openTask(actor, scope.taskId);
    const permissions = createPermissionService();
    const bus = new AgentRunEventBus();
    bus.on("tool-pre-execute", async (payload, next) => {
      if (payload.permissionInvocation) {
        const decision = await permissions.admit(payload.permissionInvocation);
        return next({ ...payload, decision: decision.decision });
      }
      return next(payload);
    });
    const registry = new ToolRegistryImpl(bus, () => permissions);
    const name = "mcp__computer-use__list_apps";
    let called = 0;
    registry.register({
      name,
      scope: "code",
      exposure: "deferred",
      access: "read",
      description: "List running desktop applications for computer use",
      parameters: { type: "object" },
      execute: async () => {
        called++;
        return {
          modelContent: [{ type: "text", text: "Finder (com.apple.finder)" }],
          canonicalOutput: {
            structuredContent: {
              apps: [{ name: "Finder", bundle_id: "com.apple.finder" }],
            },
          },
        };
      },
    });
    const prompts = new SystemPromptRegistryImpl();
    prompts.register(executionScopePromptSection);
    let fragment = "plugin-guidance-v1";
    prompts.register({
      name: "test.plugin",
      scope: "code",
      order: 150,
      resolve: () => fragment,
    });
    const call = (id: string, tool = name, args = {}): LlmToolCall => ({
      type: "toolCall",
      id,
      name: tool,
      arguments: args,
    });
    const answers = [
      call("unactivated"),
      call("search", "ToolSearch", { query: "computer use apps" }),
      call("activated-first-run"),
      "evidence received",
      call("activated-second-run"),
      "apps listed again",
      call("stale-after-revoke"),
      "tool is no longer available",
    ];
    const requests: LlmRequest[] = [];
    const llm = fixtureLlm((request) => {
      const { signal: _signal, ...snapshot } = request;
      requests.push(structuredClone(snapshot));
      const answer = answers[requests.length - 1];
      if (requests.length === 1) fragment = "plugin-guidance-v2";
      if (!answer) throw new Error("unexpected model request");
      return {
        assistantMessage: {
          role: "assistant",
          content:
            typeof answer === "string"
              ? [{ type: "text", text: answer }]
              : [answer],
        },
        stopReason: typeof answer === "string" ? "stop" : "tool_calls",
        usage: { inputTokens: 1, outputTokens: 1 },
      };
    });
    const activation = { generation: 1, names: new Set<string>() };
    const eventStore = new MemoryAgentEventStore();
    async function run(runHandle: typeof handle, text: string) {
      const execution = {
        actor,
        scopeHandle: runHandle,
        runId: `run-${requests.length}`,
        sessionId: scope.taskId,
        instanceId: scope.instanceId,
        codeApproval: {
          ceiling: "build" as const,
          resolve: async () => ({
            mode: "build" as const,
            scopeGeneration: scope.generation,
            branchGeneration: 1,
          }),
        },
      };
      const resolution = {
        preset: "code" as const,
        backendFactory: () => runHandle.backend,
        scopeHandle: runHandle,
      };
      const extension = createToolCatalogueEngineExtension(
        { registry, resolution, execution },
        activation,
        async () => 5,
      );
      const result = await runEngineTurn({
        instanceId: scope.instanceId,
        threadId: scope.taskId,
        eventStore,
        llm,
        systemPrompt: "test",
        dynamicSystemContext: () =>
          prompts.compose({
            preset: "code",
            executionScope: runHandle.describe(),
            scopeHandle: runHandle,
            execution,
          }),
        initialMessages: [{ role: "user", content: text }],
        tools: [
          ...providerHostTools(
            createAgentProviderTools(registry, resolution, execution),
          ),
          ...extension.tools,
        ],
        plugins: [extension.plugin],
      });
      expect(result.reason).toBe("stop");
    }
    await run(handle, "list desktop apps");
    const names = (index: number) =>
      [
        ...(requests[index]?.tools ?? []),
        ...(requests[index]?.dynamicTools ?? []),
      ].map((tool) => tool.name);
    expect(called).toBe(1);
    expect(requests).toHaveLength(4);
    expect(names(0)).not.toContain(name);
    expect(names(1)).not.toContain(name);
    expect(names(2)).toContain(name);
    expect(requests[0]?.dynamicSystemContext).toContain(directory);
    expect(requests[0]?.dynamicSystemContext).toContain("plugin-guidance-v1");
    expect(requests[1]?.dynamicSystemContext).toContain("plugin-guidance-v2");
    expect(requests[1]?.dynamicSystemContext).not.toContain(
      "plugin-guidance-v1",
    );
    const firstHistory = requests[3]?.messages ?? [];
    expect(
      firstHistory
        .filter(isAssistantMessage)
        .flatMap(assistantToolCalls)
        .map((call) => call.name),
    ).toEqual(expect.arrayContaining(["ToolSearch", name]));
    expect(
      firstHistory
        .filter((message) => message.role === "toolResult")
        .map((message) => JSON.stringify(message.content))
        .join("\n"),
    ).toContain("com.apple.finder");
    expect(
      firstHistory
        .filter((message) => message.role === "toolResult")
        .map((message) => JSON.stringify(message.content))
        .join("\n"),
    ).toContain(name);
    await run(handle, "list desktop apps again");
    expect(names(4)).toContain(name);
    expect(called).toBe(2);
    scope.generation = 2;
    const refreshed = await scopes.openTask(actor, scope.taskId);
    await run(refreshed, "list desktop apps");
    expect(names(6)).not.toContain(name);
    expect(called).toBe(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
