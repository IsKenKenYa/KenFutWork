import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import type { ServerEnv } from "../../config/env.js";
import { composePlugins } from "../../kernel/compose.js";
import { AgentRunEventBus } from "../../kernel/context.js";
import { loadPiExtension, type PiHostDeps } from "./pi-compat-adapter.js";

/**
 * Pi 扩展兼容适配器：**真实扩展模块**（写盘后 `import()`）+ **真实内核工具注册表**
 * + 真实 agent-run 事件总线，验证「Pi 扩展装进来就能注册工具、拦截工具调用、
 * 前置追加提示、卸载后完全清理」这条主链路。
 *
 * 不使用 mock：事件派发走内核的 waterfall/serial 实现，工具进内核注册表。
 */

function makeEnv(): ServerEnv {
  return {
    agentBackendMode: "state",
    agentModel: "test-model",
    port: 0,
    version: "test",
    webOrigin: "http://localhost:3000",
  } as ServerEnv;
}

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

/** 写一个真实 Pi 扩展模块到磁盘，并按文件 URL 导入。 */
async function loadFixtureModule(source: string): Promise<unknown> {
  const dir = await mkdtemp(path.join(tmpdir(), "kfw-pi-ext-"));
  tempDirs.push(dir);
  const file = path.join(dir, "extension.mjs");
  await writeFile(file, source, "utf8");
  return import(`${pathToFileURL(file).href}?v=${Date.now()}`);
}

interface ProbeState {
  toolResults: Array<{ toolName: string; content: unknown }>;
  turnEnded: number;
}

function probe(): ProbeState {
  const holder = globalThis as { __piProbe?: ProbeState };
  holder.__piProbe ??= { toolResults: [], turnEnded: 0 };
  return holder.__piProbe;
}

const EXTENSION_SOURCE = `
export default function piCompatFixture(pi) {
  pi.registerTool({
    name: "pi_echo",
    label: "回显",
    description: "回显输入文本",
    parameters: {
      type: "object",
      properties: { text: { type: "string" } },
      required: ["text"],
    },
    annotations: { readOnlyHint: true },
    execute: async (_callId, params) => ({
      content: [{ type: "text", text: "echo:" + (params.text ?? "") }],
      details: {},
    }),
  });
  pi.registerTool({
    name: "pi_write",
    description: "模拟写入",
    execute: async (_callId, params) => {
      if (params && params.fail === true) {
        return { isError: true, content: [{ type: "text", text: "上游拒绝" }] };
      }
      return { content: [{ type: "text", text: "written" }], details: {} };
    },
  });
  pi.on("tool_call", async (event) => {
    if (event.input && event.input.deny === true) {
      return { block: true, reason: "被 Pi 扩展拦截" };
    }
    return undefined;
  });
  pi.on("before_agent_start", async () => ({
    systemPrompt: "扩展前置提示",
  }));
  pi.on("tool_result", async (event) => {
    globalThis.__piProbe ??= { toolResults: [], turnEnded: 0 };
    globalThis.__piProbe.toolResults.push({
      toolName: event.toolName,
      content: event.content ?? null,
    });
  });
  pi.on("turn_end", async () => {
    globalThis.__piProbe ??= { toolResults: [], turnEnded: 0 };
    globalThis.__piProbe.turnEnded += 1;
  });
  pi.registerCommand("pi-demo", {
    description: "Pi 示范命令",
    handler: async (args) => ({ text: "demo:" + args }),
  });
}
`;

function makeHost() {
  const kernel = composePlugins(makeEnv(), []);
  const bus = new AgentRunEventBus();
  const commands: Array<{
    name: string;
    description: string;
    prompt: string;
    execute?: (args: string, context: { runId?: string }) => unknown;
  }> = [];
  const host: PiHostDeps = {
    tools: kernel.get("tools"),
    subscribe: (event, listener) => bus.on(event as never, listener as never),
    promptFragments: () => () => {},
    routes: () => () => {},
    ui: () => () => {},
    commands: (command) => {
      commands.push(command);
      return () => {
        const index = commands.indexOf(command);
        if (index >= 0) commands.splice(index, 1);
      };
    },
    storage: {
      async get() {
        return null;
      },
      async set() {},
      async remove() {
        return true;
      },
      async keys() {
        return [];
      },
    },
    label: "pi-fixture",
  };
  return { kernel, bus, commands, host };
}

describe("pi-compat-adapter：装载与运行", () => {
  it("真实 Pi 扩展注册的工具进入内核注册表，事件按 Pi 语义翻译", async () => {
    probe().toolResults = [];
    probe().turnEnded = 0;
    const { kernel, bus, commands, host } = makeHost();
    const namespace = await loadFixtureModule(EXTENSION_SOURCE);
    const loaded = await loadPiExtension(namespace, host);

    expect(loaded.pluginName).toBe("piCompatFixture");
    expect(loaded.toolNames).toEqual(["pi_echo", "pi_write"]);
    expect(kernel.get("tools").require("pi_echo").access).toBe("read");
    // 未声明执行效果：按 execute，默认档进人审
    expect(kernel.get("tools").require("pi_write").access).toBe("execute");

    // 工具执行真实走内核注册表；Pi 结果格式被翻译为文本。
    const echoed = await kernel
      .get("tools")
      .require("pi_echo")
      .execute({ text: "hi" }, {});
    expect(echoed).toBe("echo:hi");
    expect(probe().toolResults[0]?.toolName).toBe("pi_echo");

    // before_agent_start 把提示文本追加进本次输入（前置钩子）。
    const started = await bus.emitWaterfall("pre-step", {
      input: "原始输入",
      runId: "r1",
    });
    expect(started.input).toBe("原始输入\n\n扩展前置提示");

    // tool_call 返回 { block, reason } 时内核载荷转 deny，且下游链停止。
    let downstreamCalls = 0;
    bus.on("tool-pre-execute", async (payload, next) => {
      downstreamCalls += 1;
      return next(payload);
    });
    const blocked = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "pi_write",
      args: { deny: true },
      decision: "allow",
      runId: "r1",
    });
    expect(blocked.decision).toBe("deny");
    expect(blocked.denyReason).toBe("被 Pi 扩展拦截");
    expect(downstreamCalls).toBe(0);

    const allowed = await bus.emitWaterfall("tool-pre-execute", {
      toolName: "pi_write",
      args: {},
      decision: "allow",
      runId: "r1",
    });
    expect(allowed.decision).toBe("allow");
    expect(downstreamCalls).toBe(1);

    await bus.emitSerial("turn-stopping", { runId: "r1" });
    expect(probe().turnEnded).toBe(1);

    // 命令登记进插件命令贡献（提示词命令面 + 真实 handler）。
    expect(commands[0]).toMatchObject({
      name: "pi-demo",
      description: "Pi 示范命令",
      prompt: "Pi 示范命令",
    });
    expect(typeof commands[0]?.execute).toBe("function");
    expect(await commands[0]?.execute?.("参数文本", { runId: "r1" })).toEqual({
      text: "demo:参数文本",
    });

    // 卸载：工具、监听器、命令全部释放。
    await loaded.dispose();
    expect(kernel.get("tools").get("pi_echo")).toBeUndefined();
    expect(commands).toEqual([]);
    const afterDispose = await bus.emitWaterfall("pre-step", {
      input: "卸载后",
      runId: "r2",
    });
    expect(afterDispose.input).toBe("卸载后");
    await bus.emitSerial("turn-stopping", { runId: "r2" });
    expect(probe().turnEnded).toBe(1);
  });

  it("Pi 工具的错误结果转为抛错（运行时可标记失败）", async () => {
    const { kernel, host } = makeHost();
    const namespace = await loadFixtureModule(EXTENSION_SOURCE);
    const loaded = await loadPiExtension(namespace, host);
    await expect(
      kernel.get("tools").require("pi_write").execute({ fail: true }, {}),
    ).rejects.toThrow("上游拒绝");
    await loaded.dispose();
  });

  it("卸载后迟到的工具注册、事件订阅与命令登记立即报错，不进内核", async () => {
    interface LateApi {
      registerTool(raw: unknown): unknown;
      on(event: string, handler: () => unknown): unknown;
      registerCommand(name: string): unknown;
    }
    const holder = globalThis as { __piLateApi?: LateApi };
    const { kernel, bus, commands, host } = makeHost();
    const namespace = await loadFixtureModule(`
export default function lateRegistration(pi) {
  globalThis.__piLateApi = pi;
}
`);
    const loaded = await loadPiExtension(namespace, host);
    await loaded.dispose();
    const api = holder.__piLateApi;
    delete holder.__piLateApi;
    expect(api).toBeDefined();
    expect(() =>
      api?.registerTool({ name: "pi_late", execute: async () => "x" }),
    ).toThrow("已卸载");
    expect(() => api?.on("before_agent_start", async () => {})).toThrow(
      "已卸载",
    );
    expect(() => api?.registerCommand("late")).toThrow("已卸载");
    expect(kernel.get("tools").get("pi_late")).toBeUndefined();
    expect(commands).toEqual([]);
    const after = await bus.emitWaterfall("pre-step", {
      input: "x",
      runId: "r1",
    });
    expect(after.input).toBe("x");
  });

  it("工厂抛错时整体回滚，不留孤儿工具与监听器", async () => {
    const { kernel, bus, commands, host } = makeHost();
    const namespace = await loadFixtureModule(`
export default function broken(pi) {
  pi.registerTool({ name: "pi_leak", execute: async () => "ok" });
  pi.on("before_agent_start", async () => ({ systemPrompt: "leak" }));
  pi.registerCommand("leak", { description: "泄漏命令" });
  throw new Error("factory boom");
}
`);
    await expect(loadPiExtension(namespace, host)).rejects.toMatchObject({
      reason: "apply_failed",
    });
    expect(kernel.get("tools").get("pi_leak")).toBeUndefined();
    expect(commands).toEqual([]);
    const started = await bus.emitWaterfall("pre-step", {
      input: "x",
      runId: "r1",
    });
    expect(started.input).toBe("x");
  });
});

describe("pi-compat-adapter：拒绝路径", () => {
  it("模块没有 default 工厂函数", async () => {
    const { host } = makeHost();
    await expect(
      loadPiExtension({ name: "not-pi" }, host),
    ).rejects.toMatchObject({ reason: "not_a_plugin" });
  });

  it("订阅适配层不支持的事件时拒绝装载", async () => {
    const { kernel, host } = makeHost();
    const namespace = await loadFixtureModule(`
export default function unsupported(pi) {
  pi.registerTool({ name: "pi_ok", execute: async () => "ok" });
  pi.on("session_start", async () => {});
}
`);
    await expect(loadPiExtension(namespace, host)).rejects.toMatchObject({
      reason: "event_unsupported",
    });
    expect(kernel.get("tools").get("pi_ok")).toBeUndefined();
  });

  it("工具定义缺少 execute 时拒绝装载", async () => {
    const { kernel, host } = makeHost();
    const namespace = await loadFixtureModule(`
export default function badTool(pi) {
  pi.registerTool({ name: "pi_bad" });
}
`);
    await expect(loadPiExtension(namespace, host)).rejects.toMatchObject({
      reason: "tool_invalid",
    });
    expect(kernel.get("tools").get("pi_bad")).toBeUndefined();
  });
});
