import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { LlmClient } from "../../providers/llm/types.js";
import type { SubagentDefinition } from "../subagent-definitions.js";
import { createToolResultOffloadWriter } from "../tool-result-offload-writer.js";
import { MemoryAgentEventStore } from "./event-store.js";
import { runEngineTurn } from "./loop.js";
import { createFirstPartyRunTools } from "./subagents.js";
import { calls, modelFixture, reply } from "./test-llm.js";
import type { EngineToolResult } from "./types.js";

function definition(name: string, readOnly = true): SubagentDefinition {
  return {
    name,
    label: name,
    description: name,
    systemPrompt: `role:${name}`,
    preset: "code",
    readOnly,
    tools: [],
  };
}

type Tools = ReturnType<typeof createFirstPartyRunTools>;
type Invoke = (
  name: string,
  args: Record<string, unknown>,
  id?: string,
) => Promise<EngineToolResult>;
async function runTools(
  tools: Tools,
  llm: LlmClient,
  eventStore: MemoryAgentEventStore,
  test: (invoke: Invoke) => Promise<void>,
  threadId = "root",
) {
  await runEngineTurn({
    instanceId: "local",
    threadId,
    llm,
    eventStore,
    systemPrompt: "root",
    async maintenance(ctx) {
      await test(async (name, args, id = name) => {
        const tool = tools.tools.find((entry) => entry.name === name);
        if (!tool) throw new Error(`Missing ${name}`);
        return tool.execute(args, ctx, {
          type: "toolCall",
          id,
          name,
          arguments: args,
        });
      });
    },
  });
}
const idFrom = (content: unknown) => {
  const id = /taskId=(task_[\da-f-]+)/u.exec(String(content))?.[1];
  if (!id) throw new Error("Missing task ID");
  return id;
};

it("explore、review 分别使用快慢模型与思考档位，未配置角色继承父模型", async () => {
  const fast = await modelFixture((_, res) => reply(res, "fast result"));
  const strong = await modelFixture((_, res) => reply(res, "strong result"));
  const parent = await modelFixture((_, res) => reply(res, "inherited result"));
  const resolveModel = vi.fn(({ model }: { model?: string }) =>
    model === "fast" ? fast.llm : strong.llm,
  );
  const usage = vi.fn();
  const tools = createFirstPartyRunTools({
    preset: "code",
    definitions: [
      { ...definition("explore"), reasoningLevel: "low" },
      {
        ...definition("review"),
        model: "configured-review",
        reasoningLevel: "medium",
      },
      definition("inherited"),
    ],
    subagentModelOverrides: {
      explore: { model: "fast" },
      review: { model: "strong", reasoningLevel: "high" },
    },
    resolveModel,
    plugins: (identity, routed) => [
      { onModelUsage: (tokens) => usage(identity, routed, tokens) },
    ],
  });
  await runTools(
    tools,
    parent.llm,
    new MemoryAgentEventStore(),
    async (invoke) => {
      for (const [name, result] of [
        ["explore", "fast"],
        ["review", "strong"],
        ["inherited", "inherited"],
      ] as const) {
        expect(
          (
            await invoke(
              "task",
              { subagent_type: name, description: "work" },
              `${name}-call`,
            )
          ).content,
        ).toContain(`${result} result`);
      }
    },
  );
  expect(resolveModel.mock.calls).toEqual([
    [{ model: "fast", reasoningLevel: "low" }],
    [{ model: "strong", reasoningLevel: "high" }],
  ]);
  expect([fast.hits.length, strong.hits.length, parent.hits.length]).toEqual([
    1, 1, 1,
  ]);
  for (const name of ["explore", "review", "inherited"])
    expect(usage).toHaveBeenCalledWith(
      expect.objectContaining({
        agentName: name,
        agentId: expect.stringMatching(/^engine-child:/u),
        agentCallId: `${name}-call`,
      }),
      name !== "inherited",
      expect.objectContaining({ inputTokens: 100 }),
    );
});

it("子代理长报告完整写盘并返回路径，无 writer 时保留首尾", async () => {
  const original = `start ${"被外置的内容\n".repeat(1800)} end`;
  const model = await modelFixture((_, res) => reply(res, original));
  const dir = await mkdtemp(join(tmpdir(), "engine-offload-"));
  try {
    const writer = createToolResultOffloadWriter({
      taskId: "test-task",
      runId: "run",
      maxBytes: Buffer.byteLength(original),
      guard: async () => {},
      resolvePath: async (relativePath) => join(dir, relativePath),
    });
    for (const offload of [true, false]) {
      const runtime = createFirstPartyRunTools({
        preset: "code",
        definitions: [definition("explore")],
        offloadMaxChars: 500,
        ...(offload ? { writer } : {}),
      });
      await runTools(
        runtime,
        model.llm,
        new MemoryAgentEventStore(),
        async (invoke) => {
          const result = await invoke(
            "task",
            { subagent_type: "explore", description: "report" },
            "long-report",
          );
          expect(result.content).toEqual(expect.stringContaining("start "));
          expect(result.content).toEqual(expect.stringContaining(" end"));
          expect(String(result.content).length).toBeLessThan(original.length);
          if (offload) {
            const path =
              ".kenfutwork/tool-results/test-task/run/long-report.txt";
            expect(result.content).toEqual(expect.stringContaining(path));
            expect(await readFile(join(dir, path), "utf8")).toBe(original);
          } else
            expect(result.content).not.toEqual(expect.stringContaining(".txt"));
        },
      );
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("跨运行用 resume_task_id / task_resume 沿用指定子代理历史，其他会话无法续问", async () => {
  const model = await modelFixture((_hit, res, index) =>
    reply(res, index === 0 ? "remembered answer" : `follow-up ${index}`),
  );
  const eventStore = new MemoryAgentEventStore();
  const tools = () =>
    createFirstPartyRunTools({
      preset: "code",
      definitions: [definition("review")],
    });
  let id = "";
  let originalThread = "";
  await runTools(tools(), model.llm, eventStore, async (invoke) => {
    id = idFrom(
      (
        await invoke("task", {
          subagent_type: "review",
          description: "remember the code XQ7",
        })
      ).content,
    );
    originalThread = JSON.parse(
      String((await invoke("task_output", { task_id: id })).content),
    ).threadId;
  });
  await runTools(tools(), model.llm, eventStore, async (invoke) => {
    await expect(
      invoke("task", {
        subagent_type: "explore",
        resume_task_id: id,
        description: "invalid role",
      }),
    ).rejects.toThrow("不能更换");
    expect(
      (
        await invoke("task", {
          resume_task_id: id,
          description: "what is the code?",
        })
      ).content,
    ).toBe(`follow-up 1\n\n[taskId=${id}]`);
    expect(
      (
        await invoke("task_resume", {
          resume_task_id: id,
          description: "repeat the code",
        })
      ).content,
    ).toContain("follow-up 2");
    expect(
      JSON.parse(String((await invoke("task_output", { task_id: id })).content))
        .threadId,
    ).toBe(originalThread);
  });
  await runTools(
    tools(),
    model.llm,
    eventStore,
    async (invoke) => {
      await expect(
        invoke("task_resume", {
          resume_task_id: id,
          description: "foreign task",
        }),
      ).rejects.toThrow("当前会话");
    },
    "isolated-root",
  );
  expect(model.hits[1]?.body.messages).toEqual(
    expect.arrayContaining([
      {
        role: "user",
        content: [{ type: "text", text: "remember the code XQ7" }],
      },
      { role: "assistant", content: "remembered answer" },
      { role: "user", content: [{ type: "text", text: "what is the code?" }] },
    ]),
  );
  expect(model.hits).toHaveLength(3);
});

it("进程内活跃子代理不能续问，重启遗留的运行记录可查询并沿用历史续问", async () => {
  let release: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = await modelFixture((_, res, index) => {
    if (index === 0) void ready.then(() => reply(res, "之前的报告"));
    else reply(res, "续问报告");
  });
  const store = new MemoryAgentEventStore();
  const tools = () =>
    createFirstPartyRunTools({
      preset: "code",
      definitions: [definition("review")],
    });
  const query = async (invoke: Invoke, taskId: string) =>
    JSON.parse(
      String((await invoke("task_output", { task_id: taskId })).content),
    );
  const runtime = tools();
  let taskId = "";
  let childThreadId = "";
  await runTools(runtime, model.llm, store, async (invoke) => {
    taskId = idFrom(
      (
        await invoke("task_background", {
          subagent_type: "review",
          description: "保留这段历史",
        })
      ).content,
    );
    try {
      await runTools(tools(), model.llm, store, async (other) => {
        const state = await query(other, taskId);
        expect(state.status).toBe("running");
        childThreadId = state.threadId;
        await expect(
          other("task_resume", {
            resume_task_id: taskId,
            description: "仍在运行",
          }),
        ).rejects.toThrow("仍在运行");
      });
    } finally {
      release();
      await runtime.waitForNotification();
    }
  });
  // 复现进程在写入运行记录后中断，未写入终态的持久历史。
  await store.append(childThreadId, {
    type: "task_state",
    payload: { taskId, name: "review", status: "running" },
  });
  await runTools(tools(), model.llm, store, async (invoke) => {
    expect(await query(invoke, taskId)).toMatchObject({
      status: "canceled",
      threadId: childThreadId,
    });
    expect(
      await invoke("task_resume", {
        resume_task_id: taskId,
        description: "重启后续问",
      }),
    ).toMatchObject({
      content: `续问报告\n\n[taskId=${taskId}]`,
      isError: false,
    });
    expect(await query(invoke, taskId)).toMatchObject({ status: "completed" });
  });
  expect(JSON.stringify(model.hits[1]?.body.messages)).toContain("之前的报告");
  expect(model.hits).toHaveLength(2);
});

it("后台任务可查运行和完成，读门拦截派生，深度 1 无派发工具且伪造调用不运行", async () => {
  const model = await modelFixture((_, res, index) =>
    index === 0
      ? calls(res, [
          {
            id: "illegal",
            name: "task_background",
            args: JSON.stringify({
              subagent_type: "explore",
              description: "should not run",
            }),
          },
        ])
      : reply(res, "background report"),
  );
  const tools = createFirstPartyRunTools({
    preset: "code",
    definitions: [definition("explore"), definition("mutator", false)],
    subagentMaxDepth: 1,
    dispatchGate: (def) =>
      def.readOnly ? { allowed: true } : { allowed: false, reason: "只读运行" },
  });
  await runTools(
    tools,
    model.llm,
    new MemoryAgentEventStore(),
    async (invoke) => {
      const args = { subagent_type: "mutator", description: "not allowed" };
      await expect(invoke("task", args)).rejects.toThrow("只读运行");
      await expect(invoke("task_background", args)).rejects.toThrow("只读运行");
      expect((await invoke("task_output", {})).content).toBe("[]");
      const id = idFrom(
        (
          await invoke(
            "task_background",
            { subagent_type: "explore", description: "read" },
            "dispatch",
          )
        ).content,
      );
      expect(
        JSON.parse(
          String((await invoke("task_output", { task_id: id })).content),
        ),
      ).toMatchObject({ status: "running" });
      await tools.waitForNotification();
      expect(
        JSON.parse(
          String((await invoke("task_output", { task_id: id })).content),
        ),
      ).toMatchObject({
        status: "completed",
        summary: "background report",
        threadId: expect.any(String),
      });
      expect(tools.drainNotifications()).toEqual([
        expect.objectContaining({
          taskId: id,
          agentCallId: "dispatch",
          status: "completed",
        }),
      ]);
    },
  );
  expect(model.hits).toHaveLength(2);
  expect(model.hits[0]?.body.tools).toBeUndefined();
  expect(JSON.stringify(model.hits[1]?.body.messages)).toContain("不可用");
});

it("Code 后台长命令与待办返回结果，超时能结算不响应取消的执行器", async () => {
  const model = await modelFixture((_, res) => reply(res));
  const execute = vi.fn(() => new Promise<EngineToolResult>(() => {}));
  const tools = createFirstPartyRunTools({
    preset: "code",
    definitions: [],
    executeBackground: execute,
    executeTimeoutMs: 25,
  });
  await runTools(
    tools,
    model.llm,
    new MemoryAgentEventStore(),
    async (invoke) => {
      const todos = [{ content: "check", status: "in_progress" }];
      expect(
        JSON.parse(String((await invoke("write_todos", { todos })).content)),
      ).toEqual({ todos });
      const id = idFrom(
        (
          await invoke(
            "execute_background",
            { command: "pnpm test" },
            "long-command",
          )
        ).content,
      );
      await tools.waitForNotification();
      expect(tools.drainNotifications()).toEqual([
        expect.objectContaining({
          taskId: id,
          status: "canceled",
          summary: "命令超时。",
        }),
      ]);
      expect(execute).toHaveBeenCalledWith("pnpm test", {
        signal: expect.any(AbortSignal),
        toolCallId: "long-command",
      });
    },
  );
  expect(
    createFirstPartyRunTools({
      preset: "design",
      executeBackground: execute,
    }).tools.map(({ name }) => name),
  ).not.toContain("execute_background");
});
