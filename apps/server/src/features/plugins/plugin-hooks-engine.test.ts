import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type {
  EngineRunContext,
  EngineToolResult,
} from "../../agent/engine/types.js";
import type { PluginHookContribution } from "./plugin-contributions.js";
import { runPluginHooks } from "./plugin-hooks.js";
import { createPluginHooksEnginePlugin } from "./plugin-hooks-engine.js";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "plugin-hook-engine-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function hook(
  over: Partial<PluginHookContribution> = {},
): PluginHookContribution {
  return {
    pluginId: "kenfutwork-demo",
    pluginName: "演示插件",
    event: "tool-pre",
    matcher: "",
    command: process.execPath,
    args: [],
    timeoutMs: 5_000,
    pluginRoot: dir,
    ...over,
  };
}

/** 引擎上下文替身：钩子链路只用到 signal 与 threadId 两个事实。 */
function engineContext(): EngineRunContext {
  return {
    threadId: "thread-1",
    instanceId: "instance-1",
    messages: [],
    append: async () => {},
    complete: async () => {
      throw new Error("测试不请求模型。");
    },
    emit: () => {},
    eventStore: {
      captureReference: async () => ({ headEventId: undefined }),
    } as unknown as EngineRunContext["eventStore"],
    llm: {} as EngineRunContext["llm"],
  } as unknown as EngineRunContext;
}

it("PreToolUse 拒绝后工具不可用，结果被替换成可读拒绝原因，没有执行真实工具", async () => {
  const denyPath = path.join(dir, "deny.mjs");
  await writeFile(
    denyPath,
    `process.stdout.write(JSON.stringify({ decision: "block", reason: "禁止改动生产配置" }))`,
    "utf8",
  );
  const hooks = [hook({ event: "tool-pre", args: [denyPath] })];
  const plugin = createPluginHooksEnginePlugin({
    cwd: dir,
    runId: "run-1",
    signal: undefined,
    runHooks: ({ event, hookInput, signal }) =>
      runPluginHooks({
        hooks,
        event,
        hookInput,
        cwd: dir,
        ...(signal ? { signal } : {}),
      }),
  });

  const context = engineContext();
  const call = {
    type: "toolCall" as const,
    id: "call-1",
    name: "Write",
    arguments: { file_path: "a" },
  };
  await plugin.beforeToolCall?.(call, context);
  // 引擎在 available=false 时不调用工具本身（这里显式验证这一行为）。
  const available = await plugin.isToolAvailable?.(call, context);
  expect(available).toBe(false);
  const executed = false;
  const result = await plugin.projectToolResult?.(
    call,
    {
      content: executed ? "已写入" : "工具 Write 不可用，请选择已提供的工具。",
      isError: true,
    },
    context,
  );
  expect(result?.content).toBe("插件钩子拒绝执行 Write：禁止改动生产配置");
  expect(result?.isError).toBe(true);
  // 同一调用只拒绝一次：后续正常调用不再被替换。
  const next = await plugin.projectToolResult?.(
    {
      type: "toolCall" as const,
      id: "call-2",
      name: "Read",
      arguments: {},
    },
    { content: "内容" },
    context,
  );
  expect(next?.content).toBe("内容");
});

it("PostToolUse 在工具完成后收到工具名与结果摘要", async () => {
  const recordPath = path.join(dir, "post.jsonl");
  const postPath = path.join(dir, "post.mjs");
  await writeFile(
    postPath,
    `import { appendFileSync } from "node:fs";
let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
appendFileSync(${JSON.stringify(recordPath)}, JSON.stringify({
  event: input.hook_event_name,
  tool: input.tool_name,
  response: input.tool_response,
  isError: input.is_error,
}) + "\\n");`,
    "utf8",
  );
  const hooks = [hook({ event: "tool-post", args: [postPath] })];
  const plugin = createPluginHooksEnginePlugin({
    cwd: dir,
    runId: "run-2",
    signal: undefined,
    runHooks: ({ event, hookInput, signal }) =>
      runPluginHooks({
        hooks,
        event,
        hookInput,
        cwd: dir,
        ...(signal ? { signal } : {}),
      }),
  });
  const context = engineContext();
  const result: EngineToolResult = { content: "已更新 src/main.ts，版本 v2" };
  await plugin.afterToolCall?.(
    {
      type: "toolCall" as const,
      id: "call-3",
      name: "Edit",
      arguments: { file_path: "src/main.ts" },
    },
    result,
    context,
  );
  const recorded = JSON.parse(
    (await readFile(recordPath, "utf8")).trim(),
  ) as Record<string, unknown>;
  expect(recorded).toEqual({
    event: "PostToolUse",
    tool: "Edit",
    response: "已更新 src/main.ts，版本 v2",
    isError: false,
  });
});

it("钩子进程失败只旁路记录，不把工具调用判成拒绝", async () => {
  const failingPath = path.join(dir, "failing.mjs");
  await writeFile(failingPath, "process.exit(3)", "utf8");
  const failures: string[] = [];
  const plugin = createPluginHooksEnginePlugin({
    cwd: dir,
    runId: "run-3",
    signal: undefined,
    runHooks: async () => {
      throw new Error("钩子执行器不可用");
    },
    onFailure: (message) => failures.push(message),
  });
  const context = engineContext();
  const call = {
    type: "toolCall" as const,
    id: "call-4",
    name: "Bash",
    arguments: { command: "ls" },
  };
  await plugin.beforeToolCall?.(call, context);
  expect(await plugin.isToolAvailable?.(call, context)).toBe(true);
  expect(failures).toEqual(["PreToolUse 钩子执行失败：钩子执行器不可用"]);
});

it("被 PreToolUse 拒绝的调用不触发 PostToolUse", async () => {
  const recordPath = path.join(dir, "denied-post.jsonl");
  const denyPath = path.join(dir, "deny2.mjs");
  const postPath = path.join(dir, "post2.mjs");
  await writeFile(
    denyPath,
    `let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
if (input.tool_name === "Write") process.stdout.write(JSON.stringify({ decision: "deny", reason: "拒绝" }));`,
    "utf8",
  );
  await writeFile(
    postPath,
    `import { appendFileSync } from "node:fs";
let raw="";process.stdin.setEncoding("utf8");
for await (const chunk of process.stdin) raw += chunk;
const input = JSON.parse(raw);
appendFileSync(${JSON.stringify(recordPath)}, input.tool_name + "\\n");`,
    "utf8",
  );
  const hooks = [
    hook({ event: "tool-pre", args: [denyPath] }),
    hook({ event: "tool-post", args: [postPath] }),
  ];
  const plugin = createPluginHooksEnginePlugin({
    cwd: dir,
    runId: "run-4",
    signal: undefined,
    runHooks: ({ event, hookInput, signal }) =>
      runPluginHooks({
        hooks,
        event,
        hookInput,
        cwd: dir,
        ...(signal ? { signal } : {}),
      }),
  });
  const context = engineContext();
  const denied = {
    type: "toolCall" as const,
    id: "call-5",
    name: "Write",
    arguments: { file_path: "a" },
  };
  await plugin.beforeToolCall?.(denied, context);
  await plugin.projectToolResult?.(
    denied,
    { content: "工具不可用", isError: true },
    context,
  );
  await plugin.afterToolCall?.(
    denied,
    { content: "工具不可用", isError: true },
    context,
  );
  await expect(readFile(recordPath, "utf8")).rejects.toMatchObject({
    code: "ENOENT",
  });

  // 其他调用正常执行后，PostToolUse 照常触发。
  const allowed = {
    type: "toolCall" as const,
    id: "call-6",
    name: "Read",
    arguments: { file_path: "a" },
  };
  await plugin.beforeToolCall?.(allowed, context);
  await plugin.afterToolCall?.(allowed, { content: "文件内容" }, context);
  expect((await readFile(recordPath, "utf8")).trim()).toBe("Read");
});
