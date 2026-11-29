import { describe, expect, it } from "vitest";
import { z } from "zod";
import { fixtureToolTurn } from "../../agent/provider-test-fixture.js";
import { AgentRunEventBus, ToolRegistryImpl } from "../../kernel/context.js";
import type { ToolDefinition } from "../../kernel/types.js";
import { createUnavailableExecutor } from "../computer-use/executor.js";
import { createComputerUseService } from "../computer-use/service.js";
import { createComputerUseTools } from "../computer-use/tools.js";

async function turn(
  definition: ToolDefinition,
  args: Record<string, unknown>,
  callId: string,
) {
  const registry = new ToolRegistryImpl(new AgentRunEventBus());
  registry.register(definition);
  const events = [];
  for await (const event of fixtureToolTurn({
    sessionId: "fixture-session",
    runId: "fixture-run",
    registry,
    resolution: {
      preset: "code",
      backendFactory: () => {
        throw new Error("display不得创建backend");
      },
    },
    message: { content: "测试工具" },
    calls: [
      [
        {
          type: "toolCall",
          id: callId,
          name: definition.name,
          arguments: args,
        },
      ],
    ],
  }))
    events.push(event);
  return events;
}

describe("Agent 公共工具生命周期", () => {
  it("CUA真实不可用结果沿第一方投影为error，不能显示success", async () => {
    const service = createComputerUseService({
      executor: createUnavailableExecutor("验收后端不可用"),
      governance: () => ({
        actionTimeoutMs: 1000,
        observeMaxBytes: 4096,
        screenshotMaxBytes: 4096,
        maxActionsPerRun: 20,
        sessionMaxMs: 10000,
      }),
    });
    try {
      const definition = createComputerUseTools({
        service,
        gate: async () => ({ ok: true }),
      }).find((entry) => entry.name.endsWith("list_apps"));
      if (!definition) throw new Error("缺少真实CUA发现工具");
      const events = await turn(definition, {}, "cu-unavailable");
      expect(
        events.find((event) => event.type === "tool.completed"),
      ).toMatchObject({
        status: "error",
        output: { isError: true, display: { kind: "cua", status: "failed" } },
      });
    } finally {
      await service.dispose();
    }
  });
  it("公开工具事件只投影envKeys，执行仍得到原始环境，投影不能改写调用", async () => {
    const args = { name: "local", env: { TASK_SECRET: "private-value" } };
    let executed: unknown;
    const schema = z.object({
      name: z.string(),
      env: z.record(z.string(), z.string()),
    });
    const events = await turn(
      {
        name: "install_fixture",
        description: "安装Task fixture",
        scope: "code",
        parameters: z.toJSONSchema(schema),
        zodSchema: schema,
        projectArguments: (input) => {
          const env = input.env as Record<string, string>;
          env.TASK_SECRET = "projection-mutation";
          return { name: input.name, envKeys: Object.keys(env) };
        },
        execute: async (input) => {
          executed = structuredClone(input);
          return "installed";
        },
      },
      args,
      "mcp-call",
    );
    expect(executed).toEqual(args);
    expect(args.env.TASK_SECRET).toBe("private-value");
    expect(events.find((event) => event.type === "tool.started")).toMatchObject(
      { input: { name: "local", envKeys: ["TASK_SECRET"] } },
    );
    expect(JSON.stringify(events)).not.toContain("private-value");
    expect(JSON.stringify(events)).not.toContain("projection-mutation");
  });
  it("真实工具运行以模型 call id 同源配对，并保留完整结果", async () => {
    const schema = z.object({ path: z.string() });
    const events = await turn(
      {
        name: "read_fixture",
        description: "读取测试工作目录中的文件",
        scope: "code",
        parameters: z.toJSONSchema(schema),
        zodSchema: schema,
        execute: async ({ path }) => `文件 ${path} 的正文`,
      },
      { path: "/a.ts" },
      "model-call-public-1",
    );
    expect(
      events
        .filter(
          (event) =>
            event.type === "tool.started" || event.type === "tool.completed",
        )
        .map((event) => ({
          type: event.type,
          toolCallId: event.toolCallId,
          ...(event.type === "tool.completed"
            ? { outputText: event.outputText }
            : {}),
        })),
    ).toEqual([
      { type: "tool.started", toolCallId: "model-call-public-1" },
      {
        type: "tool.completed",
        toolCallId: "model-call-public-1",
        outputText: "文件 /a.ts 的正文",
      },
    ]);
  });
});
