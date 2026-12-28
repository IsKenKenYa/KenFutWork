import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createRuntimeTestInstance } from "../../agent/runtime-test-fixtures.js";
import { AgentRunEventBus, ToolRegistryImpl } from "../../kernel/context.js";
import { createEnterPlanModeToolDefinition } from "../code-ui/enter-plan.js";
import { createExitPlanModeToolDefinition } from "../code-ui/exit-plan.js";
import { archiveTaskFixture } from "../context-history/test-fixture.js";
import type { StoredExecutionScope } from "../execution/scope-repository.js";
import { createExecutionScopes } from "../execution/scope-service.js";
import { catalogue } from "./catalogue.js";

it.each(["code", "design"] as const)(
  "共享Task的%s主Run在实际模型目录保留共享规划工具，explore不可见",
  async (preset) => {
    const task = await archiveTaskFixture();
    try {
      const registry = new ToolRegistryImpl(new AgentRunEventBus());
      registry.register(
        createEnterPlanModeToolDefinition({
          control: { enter: async () => "entered" },
        }),
      );
      registry.register(
        createExitPlanModeToolDefinition({
          control: { exit: async () => "exited" },
        }),
      );
      const names = async (handle: typeof task.handle) => {
        const state = catalogue(
          {
            registry,
            resolution: {
              preset,
              scopeHandle: handle,
              backendFactory: () => handle.backend,
            },
            execution: {
              ...task.execution,
              scopeHandle: handle,
              workContext: { preset },
              codeApproval: {
                ceiling: "yolo",
                resolve: async () => ({
                  mode: "plan",
                  scopeGeneration: task.identity.generation,
                  branchGeneration: 1,
                }),
              },
            },
          },
          { generation: task.identity.generation, names: new Set() },
          async () => 5,
        );
        await state.refresh();
        return [...state.available().map((tool) => tool.name), "ToolSearch"];
      };
      expect(await names(task.handle)).toEqual(
        expect.arrayContaining(["EnterPlanMode", "ExitPlanMode"]),
      );
      expect(await names(task.handle.derive("explore", "reader"))).toEqual([
        "ToolSearch",
      ]);
    } finally {
      await task.cleanup();
    }
  },
);

it("本轮开启完全访问保留已发现工具，收紧权限撤销旧激活和写入能力", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "kfw-tool-catalog-"));
  try {
    const root = await realpath(temporary);
    const stored: StoredExecutionScope = {
      preset: "code",
      state: "ready",
      branchGeneration: 1,
      scope: {
        instanceId: "00000000-0000-4000-8000-000000000001",
        projectId: "00000000-0000-4000-8000-000000000002",
        taskId: "00000000-0000-4000-8000-000000000003",
        generation: 1,
        rootDirectory: root,
        additionalDirectories: [],
        sandboxMode: "workspace-write",
      },
    };
    const scopes = createExecutionScopes({
      repository: { load: async () => structuredClone(stored) },
      localInstance: createRuntimeTestInstance(stored.scope.instanceId),
    });
    const handle = await scopes.openTask(
      { instanceId: stored.scope.instanceId, accessClientId: null },
      stored.scope.taskId,
    );
    const registry = new ToolRegistryImpl(new AgentRunEventBus());
    registry.register({
      name: "Read",
      scope: "code",
      exposure: "core",
      access: "read",
      description: "read a file",
      parameters: { type: "object" },
      execute: async () => "read",
    });
    registry.register({
      name: "Write",
      scope: "code",
      exposure: "core",
      access: "write",
      description: "write a file",
      parameters: { type: "object" },
      execute: async () => "write",
    });
    registry.register({
      name: "mcp__docs__lookup",
      scope: "shared",
      exposure: "deferred",
      access: "read",
      description: "lookup reference docs",
      parameters: { type: "object" },
      execute: async () => "docs",
    });
    const activation = { generation: 1, names: new Set(["mcp__docs__lookup"]) };
    const state = catalogue(
      {
        registry,
        resolution: {
          preset: "code",
          backendFactory: () => handle.backend,
          scopeHandle: handle,
        },
        execution: {
          scopeHandle: handle,
          codeApproval: {
            ceiling: "build",
            resolve: async () => {
              const mode =
                stored.scope.sandboxMode === "danger-full-access"
                  ? "yolo"
                  : "build";
              return {
                mode,
                activeCeiling: mode,
                scopeGeneration: stored.scope.generation,
                branchGeneration: stored.branchGeneration,
              };
            },
          },
        },
      },
      activation,
      async () => 5,
    );
    const modelToolNames = async () => {
      await state.refresh();
      return [
        ...state
          .available()
          .filter(
            (tool) =>
              tool.exposure !== "deferred" || activation.names.has(tool.name),
          )
          .map((tool) => tool.name),
        "ToolSearch",
      ];
    };
    expect(await modelToolNames()).toEqual([
      "Read",
      "Write",
      "mcp__docs__lookup",
      "ToolSearch",
    ]);
    stored.scope.generation = 2;
    stored.scope.sandboxMode = "danger-full-access";
    expect(await modelToolNames()).toContain("mcp__docs__lookup");
    stored.scope.generation = 3;
    stored.scope.sandboxMode = "read-only";
    expect(await modelToolNames()).toEqual(["Read", "ToolSearch"]);
    stored.scope.generation = 4;
    stored.scope.sandboxMode = "danger-full-access";
    expect(await modelToolNames()).toEqual(["Read", "Write", "ToolSearch"]);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});
