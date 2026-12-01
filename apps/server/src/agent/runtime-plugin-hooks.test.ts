import type { StreamEvent } from "@kenfutwork/shared";
import { expect, it } from "vitest";
import { AgentRunEventBus, ToolRegistryImpl } from "../kernel/context.js";
import { fixtureProvider } from "./provider-test-fixture.js";
import { createAgentRunService } from "./runtime.js";
import {
  createRuntimeTestInstance,
  RUNTIME_TEST_ACTOR,
} from "./runtime-test-fixtures.js";

/**
 * 插件钩子在运行时的接线（不是钩子实现本身）：SessionStart 起点执行一次、
 * Claude Code `Stop` 在轮次收尾、turn-stopping 之前执行。
 * 伪造模型只产生一条文本事件，真实走 createAgentRunService 的完整流。
 */

const INPUT = {
  sessionId: "session",
  conversationId: "conversation",
  canvasId: "canvas",
  prompt: "插件钩子接线",
};

async function collect(
  runtime: ReturnType<typeof createAgentRunService>,
  runId: string,
) {
  const events: StreamEvent[] = [];
  for await (const event of runtime.streamRun(runId)) events.push(event);
  return events;
}

it("SessionStart 与 Stop 钩子各执行一次，Stop 在 turn-stopping 之前", async () => {
  const order: string[] = [];
  const starts: Array<{ cwd: string }> = [];
  const stops: Array<{
    cwd: string;
    runId: string;
    delegationDepth: number;
  }> = [];
  const runtime = createAgentRunService({
    localInstance: createRuntimeTestInstance(),
    runtimeProvider: fixtureProvider(async () => {}, "轮次完成"),
    blob: {} as never,
    env: {
      agentBackendMode: "state",
      agentModel: "fixture",
      port: 0,
      version: "test",
      webOrigin: "http://127.0.0.1",
    },
    tools: new ToolRegistryImpl(new AgentRunEventBus()),
    pluginHookRunner: async ({ cwd }) => {
      starts.push({ cwd });
      order.push("start");
      return { contexts: [], results: [] };
    },
    pluginStopHookRunner: async (input) => {
      stops.push(input);
      order.push("stop");
      return { results: [] };
    },
    emitTurnStopping: async () => {
      order.push("turn-stopping");
    },
  });
  const { runId } = runtime.createRun(INPUT, { actor: RUNTIME_TEST_ACTOR });
  const events = await collect(runtime, runId);
  expect(events.some((event) => event.type === "run.completed")).toBe(true);
  expect(starts).toHaveLength(1);
  expect(stops).toHaveLength(1);
  expect(stops[0]?.runId).toBe(runId);
  expect(stops[0]?.delegationDepth).toBe(0);
  // Stop 与 SessionStart 的 cwd 都是本 run 的工作目录。
  expect(stops[0]?.cwd).toBe(starts[0]?.cwd);
  expect(order).toEqual(["start", "stop", "turn-stopping"]);
});

it("Stop 钩子抛错只记录，不阻断轮次收尾", async () => {
  const runtime = createAgentRunService({
    localInstance: createRuntimeTestInstance(),
    runtimeProvider: fixtureProvider(async () => {}, "轮次完成"),
    blob: {} as never,
    env: {
      agentBackendMode: "state",
      agentModel: "fixture",
      port: 0,
      version: "test",
      webOrigin: "http://127.0.0.1",
    },
    tools: new ToolRegistryImpl(new AgentRunEventBus()),
    pluginStopHookRunner: async () => {
      throw new Error("钩子脚本不可执行");
    },
    emitTurnStopping: async () => {},
  });
  const { runId } = runtime.createRun(INPUT, { actor: RUNTIME_TEST_ACTOR });
  const events = await collect(runtime, runId);
  expect(events.some((event) => event.type === "run.completed")).toBe(true);
});
