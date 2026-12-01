import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { instanceSettingsSchema } from "@kenfutwork/shared";
import Fastify from "fastify";
import { afterEach, expect, test } from "vitest";
import type { AgentRuntimeProvider } from "../../agent/provider-contract.js";
import { fixtureProvider } from "../../agent/provider-test-fixture.js";
import { createAgentRunService } from "../../agent/runtime.js";
import {
  createRuntimeTestInstance,
  RUNTIME_TEST_ACTOR,
} from "../../agent/runtime-test-fixtures.js";
import { registerAcpRoutes } from "../../http/acp.js";
import { AgentRunEventBus, ToolRegistryImpl } from "../../kernel/context.js";
import { createMemoryExecutionScope } from "../execution/memory-scope-fixture.js";
import { createProcessSandbox } from "../process-sandbox/service.js";
import { createTaskWorkManager } from "../task-work/service.js";
import { createMemoryTaskWorkStore } from "../task-work/test-store.js";
import { createAgentRunsAcpHost, streamEventUpdates } from "./plugin.js";
import { createAcpService } from "./service.js";
import type { AcpAgentHost, AcpSessionBinding } from "./types.js";

/**
 * ACP 互操作回归测试：真实 JSON-RPC 分派 + 真实 agentRuns 运行时（脚本化模型）+ 真实 HTTP 路由。
 *
 * 模型输出用 `fixtureProvider`（引擎与运行表都是真的，只有回复文本固定），
 * 因此用例验证的是协议往返、更新映射与取消链路，而不是替身行为。
 */

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function harness(
  options: {
    provider?: AgentRuntimeProvider;
    /** turn-end 等用户钩子；配了钩子才能验证 runtime 收尾阶段的 yield。 */
    hooks?: ReturnType<typeof instanceSettingsSchema.parse>["hooks"];
  } = {},
) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "kfw-acp-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const memory = await createMemoryExecutionScope({ rootDirectory: root });
  const scope = memory.scope.describe();
  const processSandbox = options.hooks
    ? createProcessSandbox({
        captureRoot: join(root, ".execution-output"),
        network: { allowedDomains: [], deniedDomains: [] },
      })
    : undefined;
  if (processSandbox) cleanups.push(() => processSandbox.close("ACP 测试结束"));
  const taskWork = createTaskWorkManager({
    store: createMemoryTaskWorkStore([
      {
        actor: memory.actor,
        scope,
        ownerKind: "code",
        agentId: "main",
        runId: "acp-main",
        branchGeneration: 1,
      },
    ]),
    executionHostId: root,
    resolveMaxConcurrent: async () => 4,
  });
  cleanups.push(() => taskWork.close("ACP 测试结束"));
  const runs = createAgentRunService({
    localInstance: createRuntimeTestInstance(),
    runtimeProvider: options.provider ?? fixtureProvider(undefined, "完成"),
    blob: {} as never,
    tools: new ToolRegistryImpl(new AgentRunEventBus()),
    taskWork,
    resolveTaskWorkContext: async (actor, scopeHandle, runId) => ({
      actor,
      scope: scopeHandle.describe(),
      ownerKind: "code",
      agentId: scopeHandle.agentId,
      runId,
      branchGeneration: 1,
    }),
    resolveCodeApprovalMode: async () => ({
      mode: "build",
      scopeGeneration: 1,
      branchGeneration: 1,
    }),
    ...(processSandbox ? { processSandbox } : {}),
    ...(options.hooks
      ? {
          settingsService: {
            getInstanceSettings: async () =>
              instanceSettingsSchema.parse({
                defaultModel: "fixture",
                hooks: options.hooks,
              }),
          },
        }
      : {}),
    env: {
      agentBackendMode: "state",
      agentModel: "fixture",
      port: 0,
      version: "test",
      webOrigin: "http://127.0.0.1",
    },
  });
  const host = createAgentRunsAcpHost({
    runs,
    openScope: (actor, taskId) => memory.scopes.openTask(actor, taskId),
  });
  const service = createAcpService({
    host,
    agentName: "KenFutWork",
    agentVersion: "test",
    sessionIdFactory: () => `acp_${randomUUID()}`,
  });
  cleanups.push(() => service.close());
  return {
    root,
    taskId: memory.scope.describe().taskId,
    service,
    host,
    actor: memory.actor,
  };
}

type Harnessed = Awaited<ReturnType<typeof harness>>;

function request(
  method: string,
  params?: unknown,
  id: number | string = 1,
): Record<string, unknown> {
  return {
    jsonrpc: "2.0",
    id,
    method,
    ...(params === undefined ? {} : { params }),
  };
}

function notification(method: string, params?: unknown) {
  return {
    jsonrpc: "2.0",
    method,
    ...(params === undefined ? {} : { params }),
  };
}

async function openSession(harnessed: Harnessed) {
  const response = await harnessed.service.handle(
    harnessed.actor,
    request("session/new", { taskId: harnessed.taskId }),
  );
  expect(response).toMatchObject({ jsonrpc: "2.0", id: 1 });
  const result = response?.result as { sessionId: string } | undefined;
  expect(result?.sessionId.startsWith("acp_")).toBe(true);
  if (!result) throw new Error("session/new 未返回 sessionId");
  return result.sessionId;
}

test("initialize 协商：只声明 v1，loadSession 与多模态能力如实为 false", async () => {
  const harnessed = await harness();
  const response = await harnessed.service.handle(
    harnessed.actor,
    request("initialize", { protocolVersion: 1 }),
  );
  expect(response?.error).toBeUndefined();
  expect(response?.result).toMatchObject({
    protocolVersion: 1,
    agentCapabilities: {
      loadSession: false,
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: false,
      },
    },
    agentInfo: { name: "KenFutWork", version: "test" },
    authMethods: [],
  });
});

test("initialize 参数校验：缺 protocolVersion 或类型不符都回 -32602", async () => {
  const harnessed = await harness();
  const missing = await harnessed.service.handle(
    harnessed.actor,
    request("initialize", {}),
  );
  expect(missing?.error).toMatchObject({ code: -32602 });
  const invalid = await harnessed.service.handle(
    harnessed.actor,
    request("initialize", { protocolVersion: "1" }),
  );
  expect(invalid?.error).toMatchObject({ code: -32602 });
});

test("session/new 拒绝未知 Task（应用错误 -32000，不回内部错误）", async () => {
  const harnessed = await harness();
  const response = await harnessed.service.handle(
    harnessed.actor,
    request("session/new", { taskId: randomUUID() }),
  );
  expect(response?.error).toMatchObject({ code: -32000 });
  expect(String(response?.error?.message)).toContain("Task");
});

test("session/new 参数校验：缺 taskId 回 -32602", async () => {
  const harnessed = await harness();
  const response = await harnessed.service.handle(
    harnessed.actor,
    request("session/new", { cwd: "/tmp" }),
  );
  expect(response?.error).toMatchObject({ code: -32602 });
});

test("session/new 核对 cwd：与 Task 主目录不一致时拒绝", async () => {
  const harnessed = await harness();
  const response = await harnessed.service.handle(
    harnessed.actor,
    request("session/new", { taskId: harnessed.taskId, cwd: tmpdir() }),
  );
  expect(response?.error).toMatchObject({ code: -32602 });
  expect(String(response?.error?.message)).toContain("Task 主目录");
});

test("session/prompt 运行真实一轮：回传 session/update 更新与 end_turn", async () => {
  const harnessed = await harness();
  const sessionId = await openSession(harnessed);
  const response = await harnessed.service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text: "你好" }],
      },
      2,
    ),
  );
  const result = response?.result as {
    stopReason: string;
    updates: Array<Record<string, unknown>>;
  };
  expect(result.stopReason).toBe("end_turn");
  expect(result.updates).toContainEqual({
    sessionUpdate: "agent_message_chunk",
    messageId: expect.any(String),
    content: { type: "text", text: "完成" },
  });
});

test("session/prompt 拒绝非文本内容块与未知会话", async () => {
  const harnessed = await harness();
  const sessionId = await openSession(harnessed);
  const image = await harnessed.service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
      },
      2,
    ),
  );
  expect(image?.error).toMatchObject({ code: -32602 });
  expect(String(image?.error?.message)).toContain("文本");
  const unknown = await harnessed.service.handle(
    harnessed.actor,
    request("session/prompt", {
      sessionId: "acp_missing",
      prompt: [{ type: "text", text: "你好" }],
    }),
  );
  expect(unknown?.error).toMatchObject({ code: -32000 });
});

test("同会话并发提示被 -32002 拒绝", async () => {
  const provider = fixtureProvider(async (context) => {
    await new Promise<void>((resolve) => {
      context.signal?.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
  }, "不应出现");
  const harnessed = await harness({ provider });
  const sessionId = await openSession(harnessed);
  const first = harnessed.service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: "第一轮" }] },
      2,
    ),
  );
  const second = await harnessed.service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: "第二轮" }] },
      3,
    ),
  );
  expect(second?.error).toMatchObject({ code: -32002 });
  await harnessed.service.handle(
    harnessed.actor,
    notification("session/cancel", { sessionId }),
  );
  const firstResult = await first;
  const firstBody = firstResult?.result as { stopReason: string } | undefined;
  expect(firstBody?.stopReason).toBe("cancelled");
});

test("session/cancel 通知取消在途一轮，提示以 cancelled 结束", async () => {
  const provider = fixtureProvider(async (context) => {
    await new Promise<void>((resolve) => {
      context.signal?.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
  }, "不应出现");
  const harnessed = await harness({ provider });
  const sessionId = await openSession(harnessed);
  const prompt = harnessed.service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      { sessionId, prompt: [{ type: "text", text: "打到一半" }] },
      2,
    ),
  );
  const cancelled = await harnessed.service.handle(
    harnessed.actor,
    notification("session/cancel", { sessionId }),
  );
  // 通知没有 id：服务返回 undefined，HTTP 侧回 204。
  expect(cancelled).toBeUndefined();
  const result = await prompt;
  const resultBody = result?.result as { stopReason: string } | undefined;
  expect(resultBody?.stopReason).toBe("cancelled");
});

test("未知方法与非法信封分别回 -32601 与 -32600", async () => {
  const harnessed = await harness();
  const unknown = await harnessed.service.handle(
    harnessed.actor,
    request("session/load", { sessionId: "x" }),
  );
  expect(unknown?.error).toMatchObject({
    code: -32601,
    message: expect.stringContaining("session/load"),
  });
  const malformed = await harnessed.service.handle(harnessed.actor, {
    jsonrpc: "1.0",
    id: 9,
    method: "initialize",
  });
  expect(malformed).toMatchObject({
    jsonrpc: "2.0",
    id: null,
    error: { code: -32600 },
  });
});

test("真实 Run 事件映射：工具生命周期与失败原因都进 ACP 更新", () => {
  const updates = streamEventUpdates({
    type: "tool.started",
    runId: "run",
    toolCallId: "call",
    toolName: "Read",
    input: { file_path: "a.txt" },
    timestamp: "2026-10-01T00:00:00Z",
  });
  expect(updates).toEqual([
    {
      sessionUpdate: "tool_call",
      toolCallId: "call",
      title: "Read",
      kind: "read",
      status: "in_progress",
      rawInput: { file_path: "a.txt" },
    },
  ]);
  const failed = streamEventUpdates({
    type: "run.failed",
    runId: "run",
    error: { code: "run_failed", message: "模型不可用" },
    timestamp: "2026-10-01T00:00:00Z",
  });
  expect(failed).toEqual([
    {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "本轮运行失败：模型不可用" },
    },
  ]);
});

test("HTTP 入口：真实路由 401 / 200 / 204 与 JSON-RPC 错误体", async () => {
  const harnessed = await harness();
  const app = Fastify();
  cleanups.push(() => app.close());
  let authenticated: typeof RUNTIME_TEST_ACTOR | null = RUNTIME_TEST_ACTOR;
  await registerAcpRoutes(app, {
    localAccess: { authenticate: async () => authenticated },
    acp: harnessed.service,
  });
  const payload = request("initialize", { protocolVersion: 1 });
  authenticated = null;
  const denied = await app.inject({
    method: "POST",
    url: "/api/acp/rpc",
    payload,
  });
  expect(denied.statusCode).toBe(401);
  expect(denied.json()).toMatchObject({
    error: { code: "unauthorized" },
  });
  authenticated = RUNTIME_TEST_ACTOR;
  const ok = await app.inject({
    method: "POST",
    url: "/api/acp/rpc",
    payload,
  });
  expect(ok.statusCode).toBe(200);
  expect(ok.json()).toMatchObject({ jsonrpc: "2.0", id: 1 });
  // 非法信封仍回 200，但体内是 -32600 错误对象（标准客户端按 JSON-RPC 解析）。
  const malformed = await app.inject({
    method: "POST",
    url: "/api/acp/rpc",
    payload: { jsonrpc: "1.0", id: 2, method: "initialize" },
  });
  expect(malformed.statusCode).toBe(200);
  expect(malformed.json()).toMatchObject({
    id: null,
    error: { code: -32600 },
  });
  // 无 id 的通知回 204 空响应。
  const sessionId = await openSession(harnessed);
  const notified = await app.inject({
    method: "POST",
    url: "/api/acp/rpc",
    payload: notification("session/cancel", { sessionId }),
  });
  expect(notified.statusCode).toBe(204);
  expect(notified.body).toBe("");
});

test.skipIf(process.platform === "win32")(
  "取消后仍消费到终态：turn-end 钩子收尾释放前台锁，同一 Task 立刻能发下一轮",
  async () => {
    let markStarted = () => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let providerCalls = 0;
    const provider = fixtureProvider(async (context) => {
      providerCalls += 1;
      if (providerCalls > 1) return;
      markStarted();
      await new Promise<void>((resolve) => {
        context.signal?.addEventListener("abort", () => resolve(), {
          once: true,
        });
      });
    }, "完成");
    const harnessed = await harness({
      provider,
      hooks: [{ event: "turn-end", command: "echo hook-end" }],
    });
    const sessionId = await openSession(harnessed);
    const first = harnessed.service.handle(
      harnessed.actor,
      request(
        "session/prompt",
        { sessionId, prompt: [{ type: "text", text: "第一轮" }] },
        2,
      ),
    );
    await started;
    await harnessed.service.handle(
      harnessed.actor,
      notification("session/cancel", { sessionId }),
    );
    const firstResult = await first;
    const firstBody = firstResult?.result as { stopReason: string } | undefined;
    expect(firstBody?.stopReason).toBe("cancelled");
    // 取消后立刻再发：若上一轮的前台锁没释放，这里会以 run.failed 结束。
    const second = await harnessed.service.handle(
      harnessed.actor,
      request(
        "session/prompt",
        { sessionId, prompt: [{ type: "text", text: "第二轮" }] },
        3,
      ),
    );
    expect(second?.error).toBeUndefined();
    const secondBody = second?.result as {
      stopReason: string;
      updates: Array<Record<string, unknown>>;
    };
    expect(secondBody.stopReason).toBe("end_turn");
    expect(secondBody.updates).toContainEqual({
      sessionUpdate: "agent_message_chunk",
      messageId: expect.any(String),
      content: { type: "text", text: "完成" },
    });
    expect(
      secondBody.updates.some((update) =>
        JSON.stringify(update).includes("本轮运行失败"),
      ),
    ).toBe(false);
  },
);

test("会话超上限淘汰最旧空闲并关闭绑定；关停先取消在途提示", async () => {
  let markRunning = () => {};
  const running = new Promise<void>((resolve) => {
    markRunning = resolve;
  });
  const provider = fixtureProvider(async (context) => {
    markRunning();
    await new Promise<void>((resolve) => {
      context.signal?.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
  }, "不应出现");
  const harnessed = await harness({ provider });
  const closedBindings: AcpSessionBinding[] = [];
  const host: AcpAgentHost = {
    async open(actor, input) {
      const binding = await harnessed.host.open(actor, input);
      const tracked: AcpSessionBinding = {
        ...binding,
        close: async () => {
          closedBindings.push(tracked);
          await binding.close();
        },
      };
      return tracked;
    },
    prompt: (turn) => harnessed.host.prompt(turn),
    cancel: (actor, session) => harnessed.host.cancel(actor, session),
  };
  let ordinal = 0;
  const service = createAcpService({
    host,
    agentName: "KenFutWork",
    agentVersion: "test",
    sessionIdFactory: () => {
      ordinal += 1;
      return `acp_s${ordinal}`;
    },
  });
  const app = Fastify();
  await registerAcpRoutes(app, {
    localAccess: { authenticate: async () => RUNTIME_TEST_ACTOR },
    acp: service,
  });
  cleanups.push(() => app.close());
  const sessionIds: string[] = [];
  for (let index = 0; index < 65; index += 1) {
    const response = await service.handle(
      harnessed.actor,
      request("session/new", { taskId: harnessed.taskId }),
    );
    const result = response?.result as { sessionId: string } | undefined;
    if (!result) throw new Error("session/new 未返回 sessionId");
    sessionIds.push(result.sessionId);
  }
  // 65 > 64：最旧的空闲会话被淘汰并关闭绑定。
  expect(closedBindings).toHaveLength(1);
  const evicted = await service.handle(
    harnessed.actor,
    request(
      "session/prompt",
      {
        sessionId: sessionIds[0],
        prompt: [{ type: "text", text: "旧会话" }],
      },
      2,
    ),
  );
  expect(evicted?.error).toMatchObject({ code: -32000 });
  expect(String(evicted?.error?.message)).toContain("不存在");
  // HTTP 关停：preClose 取消在途提示，长请求不会阻塞停机。
  const pending = app.inject({
    method: "POST",
    url: "/api/acp/rpc",
    payload: request(
      "session/prompt",
      {
        sessionId: sessionIds[64],
        prompt: [{ type: "text", text: "最后一轮" }],
      },
      3,
    ),
  });
  await running;
  await app.close();
  const response = await pending;
  expect(response.statusCode).toBe(200);
  const body = response.json() as { result?: { stopReason: string } };
  expect(body.result?.stopReason).toBe("cancelled");
  expect(closedBindings).toHaveLength(65);
});
