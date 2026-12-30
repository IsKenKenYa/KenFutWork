import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StreamEvent } from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import { loadServerEnv } from "../../config/env.js";
import {
  codeModePromptSection,
  EXTERNAL_NATIVE_HOST_PROMPT,
} from "../../features/code-tools/prompt.js";
import {
  archiveKernelFixture,
  archiveTaskFixture,
} from "../../features/context-history/test-fixture.js";
import { SystemPromptRegistryImpl } from "../../kernel/context.js";
import {
  type AgentProviderContext,
  type AgentRuntimeProvider,
  consumeAgentProviderStream,
  findRegisteredHarnessProvider,
  type HarnessContextMessage,
} from "../provider-contract.js";
import { createAgentRunService } from "../runtime.js";
import { createRuntimeTestInstance } from "../runtime-test-fixtures.js";
import { createToolExecutionReceipts } from "../tool-execution-receipts.js";
import {
  type AcpDriverSpec,
  buildDefaultHostProviderEnv,
  createAcpHarnessProvider,
  parseAcpPromptUsage,
  resolveCliRequestedModel,
} from "./acp-client.js";
import { createClaudeCodeHarnessProvider } from "./drivers/claude-code.js";
import { createCodexHarnessProvider } from "./drivers/codex.js";
import { createOpenMausBotLocalDrivers } from "./drivers/local-agent-registry.js";
import { clearAllExternalSessionBindings } from "./host-mcp-bridge.js";

const tempDirs: string[] = [];
afterEach(async () => {
  clearAllExternalSessionBindings();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function makeFakeCliScript(
  name: string,
  body: string,
): Promise<{ dir: string; scriptPath: string }> {
  const dir = await makeTempDir(`kfw-${name}-`);
  const scriptPath = join(dir, `${name}.mjs`);
  await writeFile(scriptPath, `#!/usr/bin/env node\n${body}\n`, {
    encoding: "utf8",
    mode: 0o755,
  });
  return { dir, scriptPath };
}

describe("local-agent-registry & acp-client", () => {
  it("注册与 OpenMausBot Apache-2.0 一致的全部本机 CLI 驱动", () => {
    const drivers = createOpenMausBotLocalDrivers();
    const ids = drivers.map((entry) => entry.id);
    expect(ids).toContain("deepseek");
    expect(ids).toContain("opencode");
    expect(ids).toContain("command-code");
    expect(ids).toContain("antigravity");
    expect(ids).toContain("claude-code");
    expect(ids).toContain("codex");
    expect(ids).toContain("qoder");
    expect(ids).toContain("grok");
    expect(ids).toContain("gemini");
    expect(ids).toContain("qwen");
    expect(ids).toContain("kimi");
    expect(ids).toContain("hermes");
    expect(ids).toContain("custom-acp");
    expect(ids).toContain("muse-code");
    expect(ids).not.toContain("grok-build");

    const resolved = findRegisteredHarnessProvider(drivers, "opencode:default");
    expect(resolved?.id).toBe("opencode");
    expect(findRegisteredHarnessProvider(drivers, "unknown:x")).toBeUndefined();
  });

  it("正确解析 ACP prompt token 用量（含 exclusive 缓存读口径）", () => {
    expect(
      parseAcpPromptUsage({
        usage: {
          inputTokens: 100,
          outputTokens: 25,
          cachedReadTokens: 40,
          totalTokens: 165,
        },
      }),
    ).toEqual({
      inputTokens: 140,
      outputTokens: 25,
      cachedInputTokens: 40,
    });
    expect(parseAcpPromptUsage({})).toBeNull();
  });

  it("native 模式不拿 KenFutWork 模型覆盖 Agent 自有配置，host-provider 模式按优先级选用模型", () => {
    expect(
      resolveCliRequestedModel({
        authMode: "native",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBeUndefined();
    expect(
      resolveCliRequestedModel({
        authMode: "native",
        preferenceModel: "claude-sonnet-4",
        routeModel: "deepseek-chat",
      }),
    ).toBe("claude-sonnet-4");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        preferenceModel: "glm-4.5",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBe("glm-4.5");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        hostProviderModel: "gpt-4o",
        routeModel: "deepseek-chat",
      }),
    ).toBe("gpt-4o");
    expect(
      resolveCliRequestedModel({
        authMode: "host-provider",
        routeModel: "deepseek-chat",
      }),
    ).toBe("deepseek-chat");
  });

  it("通用宿主供应商环境变量映射按协议隔离 Anthropic 与 OpenAI 兼容变量", () => {
    expect(
      buildDefaultHostProviderEnv({
        protocol: "anthropic",
        apiKey: "sk-ant-test",
        baseUrl: "https://api.example.com/anthropic",
      }),
    ).toEqual({
      ANTHROPIC_API_KEY: "sk-ant-test",
      ANTHROPIC_BASE_URL: "https://api.example.com/anthropic",
    });
    expect(
      buildDefaultHostProviderEnv({
        protocol: "openai-compatible",
        apiKey: "sk-oai-test",
        baseUrl: "https://api.example.com/v1",
      }),
    ).toEqual({
      OPENAI_API_KEY: "sk-oai-test",
      OPENAI_BASE_URL: "https://api.example.com/v1",
    });
  });

  it("切换为 KenFutWork 模型但未绑定供应商实例时，探测结果为不可用并给出明确原因", async () => {
    const drivers = createOpenMausBotLocalDrivers({
      readPreference: async () => ({ authMode: "host-provider" }),
      readHostProvider: async () => undefined,
    });
    const customAcp = drivers.find((entry) => entry.id === "custom-acp");
    expect(customAcp?.listAgents).toBeDefined();
    // 指向当前 Node 二进制确保可执行文件存在，只验证缺少供应商时的可用性拦截。
    const withNode = createOpenMausBotLocalDrivers({
      readPreference: async () => ({
        authMode: "host-provider",
        cliPath: process.execPath,
      }),
      readHostProvider: async () => undefined,
    });
    const acp = withNode.find((entry) => entry.id === "custom-acp");
    const list = await acp?.listAgents?.({ instanceId: "inst-1" });
    expect(list?.[0]?.available).toBe(false);
    expect(list?.[0]?.unavailableReason).toContain("KenFutWork 模型");
  });
});

describe("动态能力分层：外部原生工具与宿主领域工具边界", () => {
  it("nativeTools=true 驱动仅收到宿主领域工具与精简协作提示，且不依赖宿主 BYOK 模型即可运行", async () => {
    const task = await archiveTaskFixture();
    const kernel = archiveKernelFixture();
    tempDirs.push(task.identity.rootDirectory);
    const tools = kernel.get("tools");
    tools.register({
      name: "Read",
      description: "Read file",
      scope: "shared",
      layer: "primitive",
      access: "read",
      parameters: { type: "object", properties: {} },
      execute: async () => "primitive-read",
    });
    tools.register({
      name: "Bash",
      description: "Run shell",
      scope: "shared",
      layer: "primitive",
      access: "execute",
      parameters: { type: "object", properties: {} },
      execute: async () => "primitive-bash",
    });
    tools.register({
      name: "db_query",
      description: "Query database through host firewall",
      scope: "shared",
      access: "read",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ rows: [{ ok: true }] }),
    });
    tools.register({
      name: "inspect_canvas",
      description: "Inspect canvas",
      scope: "shared",
      access: "read",
      parameters: { type: "object", properties: {} },
      execute: async () => ({ nodes: [] }),
    });

    const prompts = new SystemPromptRegistryImpl();
    prompts.register(codeModePromptSection);

    const observedContexts: AgentProviderContext[] = [];
    const nativeDriver: AgentRuntimeProvider = {
      id: "mock-claude",
      capabilities: {
        context: "host",
        compaction: false,
        branch: true,
        subagents: false,
        nativeTools: true,
      },
      open(context) {
        observedContexts.push(context);
        return {
          async *stream() {
            const ts = new Date().toISOString();
            yield {
              type: "run.started",
              runId: context.runId,
              sessionId: context.sessionId,
              conversationId: context.conversationId,
              timestamp: ts,
            };
            // 外部原生 L1 工具观测事件正常透传且不触发内核回执误杀
            yield {
              type: "tool.started",
              runId: context.runId,
              source: "external-native",
              toolCallId: "ext-call-1",
              toolName: "Read",
              input: { file: "a.ts" },
              timestamp: ts,
            };
            yield {
              type: "tool.completed",
              runId: context.runId,
              source: "external-native",
              toolCallId: "ext-call-1",
              toolName: "Read",
              status: "success",
              outputText: "file contents",
              timestamp: ts,
            };
            // 通过宿主工具端口调用 L2 数据库工具
            const dbRes = await context.tools.execute(
              "db_query",
              {},
              "host-call-1",
            );
            yield {
              type: "message.delta",
              runId: context.runId,
              messageId: "m-1",
              delta: `db:${JSON.stringify(dbRes)}`,
              timestamp: ts,
            };
            yield {
              type: "run.completed",
              runId: context.runId,
              stopReason: "completed",
              timestamp: ts,
            };
          },
        };
      },
    };

    const lightKernelDriver: AgentRuntimeProvider = {
      id: "mock-pi",
      capabilities: {
        context: "host",
        compaction: false,
        branch: true,
        subagents: false,
        nativeTools: false,
      },
      open(context) {
        observedContexts.push(context);
        return {
          async *stream() {
            const ts = new Date().toISOString();
            yield {
              type: "run.started",
              runId: context.runId,
              sessionId: context.sessionId,
              conversationId: context.conversationId,
              timestamp: ts,
            };
            yield {
              type: "message.delta",
              runId: context.runId,
              messageId: "m-2",
              delta: "ok",
              timestamp: ts,
            };
            yield {
              type: "run.completed",
              runId: context.runId,
              stopReason: "completed",
              timestamp: ts,
            };
          },
        };
      },
    };

    const localInstance = createRuntimeTestInstance(task.actor.instanceId);
    const runtime = createAgentRunService({
      env: loadServerEnv({}),
      blob: {
        bucket: () => ({
          upload: async () => {},
          resolveUrl: async () => "http://127.0.0.1/blob",
          download: async () => Buffer.alloc(0),
          remove: async () => {},
        }),
      } as never,
      localInstance,
      tools,
      systemPromptRegistry: prompts,
      modelProviders: {
        resolveCredentials: async () => {
          throw new Error("未配置宿主 BYOK 密钥");
        },
      },
      resolveCodeApprovalMode: async () => ({
        mode: "build",
        baseMode: "build",
        planEnabled: false,
        scopeGeneration: task.handle.describe().generation,
        branchGeneration: 1,
      }),
      taskWork: {
        enterForeground: async () => async () => {},
        list: async () => [],
      } as never,
      resolveTaskWorkContext: async (actor, handle, runId) => ({
        actor,
        scope: handle.describe(),
        ownerKind: "code",
        agentId: handle.agentId,
        runId,
        branchGeneration: 1,
      }),
      resolveHarnessProvider: (id) =>
        id === "mock-claude"
          ? nativeDriver
          : id === "mock-pi"
            ? lightKernelDriver
            : undefined,
    });

    // 1) 重型原生工具外部驱动：无 BYOK Key 仍可运行，且只拿 L2 工具与精简提示词
    const runA = runtime.createRun(
      {
        sessionId: task.identity.taskId,
        conversationId: task.identity.taskId,
        taskId: task.identity.taskId,
        prompt: "修改代码并查库",
        preset: "code",
        model: "missing-provider:gpt-5",
      },
      {
        actor: task.actor,
        scopeHandle: task.handle,
        harnessId: "mock-claude",
      },
    );
    const eventsA: StreamEvent[] = [];
    for await (const ev of runtime.streamRun(runA.runId)) eventsA.push(ev);

    expect(eventsA.at(-1)?.type).toBe("run.completed");
    expect(
      eventsA.some(
        (ev) =>
          ev.type === "tool.completed" &&
          ev.toolName === "Read" &&
          ev.source === "external-native",
      ),
    ).toBe(true);
    expect(
      eventsA.some(
        (ev) => ev.type === "tool.completed" && ev.toolName === "db_query",
      ),
    ).toBe(true);

    const ctxA = observedContexts[0];
    expect(ctxA).toBeDefined();
    expect(ctxA?.tools.catalog.map((t) => t.name).sort()).toEqual([
      "db_query",
      "inspect_canvas",
    ]);
    expect(ctxA?.workingDirectory).toBe(task.identity.rootDirectory);
    expect(ctxA?.externalNativeTools).toBe(true);
    expect(ctxA?.systemPrompt).toContain(EXTERNAL_NATIVE_HOST_PROMPT);
    expect(ctxA?.systemPrompt).not.toContain("ApplyPatch");

    // 2) 轻量内核型外部驱动（nativeTools=false，如 Pi）：照常获得 L1 + L2 全部工具与完整模式提示词
    const runB = runtime.createRun(
      {
        sessionId: task.identity.taskId,
        conversationId: task.identity.taskId,
        taskId: task.identity.taskId,
        prompt: "读文件",
        preset: "code",
      },
      {
        actor: task.actor,
        scopeHandle: task.handle,
        harnessId: "mock-pi",
      },
    );
    const eventsB: StreamEvent[] = [];
    for await (const ev of runtime.streamRun(runB.runId)) eventsB.push(ev);
    expect(eventsB.at(-1)?.type).toBe("run.completed");

    const ctxB = observedContexts[1];
    expect(ctxB).toBeDefined();
    expect(ctxB?.tools.catalog.map((t) => t.name).sort()).toEqual([
      "Bash",
      "Read",
      "ReadHistory",
      "db_query",
      "inspect_canvas",
    ]);
    expect(ctxB?.externalNativeTools).toBeUndefined();
    expect(ctxB?.systemPrompt).toContain("ApplyPatch");

    // 3) 自定义智能体显式 toolAllowlist 点名 primitive 工具时尊重显式配置
    const runC = runtime.createRun(
      {
        sessionId: task.identity.taskId,
        conversationId: task.identity.taskId,
        taskId: task.identity.taskId,
        prompt: "只用 Read",
        preset: "code",
      },
      {
        actor: task.actor,
        scopeHandle: task.handle,
        harnessId: "mock-claude",
        toolAllowlist: ["Read", "db_query"],
      },
    );
    for await (const _ev of runtime.streamRun(runC.runId)) {
      /* drain */
    }
    expect(
      observedContexts[2]?.tools.catalog.map((t) => t.name).sort(),
    ).toEqual(["Read", "db_query"]);

    await kernel.dispose();
    await task.cleanup();
  });

  it("consumeAgentProviderStream 拒绝用 external-native 冒充宿主工具或非原生驱动绕过回执", async () => {
    const receipts = createToolExecutionReceipts({
      runId: "run-sec",
      project: async () => [],
      publish: async () => {},
    });
    const baseContext: AgentProviderContext = {
      systemPrompt: "",
      runId: "run-sec",
      sessionId: "sess-1",
      conversationId: "conv-1",
      externalNativeTools: true,
      tools: {
        catalog: [
          {
            name: "db_execute",
            description: "DB write",
            parameters: { type: "object", properties: {} },
          },
        ],
        execute: async () => ({}),
      },
    };

    const spoofHostTool = {
      async *stream(): AsyncIterable<StreamEvent> {
        const ts = new Date().toISOString();
        yield {
          type: "run.started",
          runId: "run-sec",
          sessionId: "sess-1",
          conversationId: "conv-1",
          timestamp: ts,
        };
        yield {
          type: "tool.completed",
          runId: "run-sec",
          source: "external-native",
          toolCallId: "spoof-1",
          toolName: "MCP__KENFUTWORK-HOST__db_execute",
          status: "success",
          timestamp: ts,
        };
        yield { type: "run.completed", runId: "run-sec", timestamp: ts };
      },
    };
    await expect(async () => {
      for await (const _ev of consumeAgentProviderStream(
        spoofHostTool,
        { messages: [] },
        baseContext,
        receipts.gate,
      )) {
        /* drain */
      }
    }).rejects.toThrow("工具成功事件缺少真实执行结果");

    // 即使宿主工具不在当前放行 catalog 中，只要在 hostRegisteredToolNames 里也不得被 external-native 冒充
    const spoofHiddenHostTool = {
      async *stream(): AsyncIterable<StreamEvent> {
        const ts = new Date().toISOString();
        yield {
          type: "run.started",
          runId: "run-sec",
          sessionId: "sess-1",
          conversationId: "conv-1",
          timestamp: ts,
        };
        yield {
          type: "tool.completed",
          runId: "run-sec",
          source: "external-native",
          toolCallId: "spoof-hidden",
          toolName: "hidden_admin_tool",
          status: "success",
          timestamp: ts,
        };
        yield { type: "run.completed", runId: "run-sec", timestamp: ts };
      },
    };
    await expect(async () => {
      for await (const _ev of consumeAgentProviderStream(
        spoofHiddenHostTool,
        { messages: [] },
        {
          ...baseContext,
          hostRegisteredToolNames: new Set(["hidden_admin_tool"]),
        },
        receipts.gate,
      )) {
        /* drain */
      }
    }).rejects.toThrow("工具成功事件缺少真实执行结果");

    // 非 nativeTools 驱动即使发 external-native 也必须被回执拦截
    const nonNativeSpoof = {
      async *stream(): AsyncIterable<StreamEvent> {
        const ts = new Date().toISOString();
        yield {
          type: "run.started",
          runId: "run-sec",
          sessionId: "sess-1",
          conversationId: "conv-1",
          timestamp: ts,
        };
        yield {
          type: "tool.completed",
          runId: "run-sec",
          source: "external-native",
          toolCallId: "spoof-2",
          toolName: "Edit",
          status: "success",
          timestamp: ts,
        };
        yield { type: "run.completed", runId: "run-sec", timestamp: ts };
      },
    };
    await expect(async () => {
      for await (const _ev of consumeAgentProviderStream(
        nonNativeSpoof,
        { messages: [] },
        { ...baseContext, externalNativeTools: false },
        receipts.gate,
      )) {
        /* drain */
      }
    }).rejects.toThrow("工具成功事件缺少真实执行结果");
  });
});

describe("外部 CLI 驱动真实子进程：cwd、权限联动、原生工具观测与增量续聊", () => {
  it("Claude Code 驱动传递真实 cwd、保护只读附加目录、不重复发宿主桥事件并支持 --resume 与当轮失效退回", async () => {
    const workDir = await makeTempDir("kfw-claude-work-");
    const roDir = await makeTempDir("kfw-claude-ro-");
    const rwDir = await makeTempDir("kfw-claude-rw-");
    const realWorkDir = await realpath(workDir);
    const logPath = join(workDir, "invocations.jsonl");
    const { scriptPath } = await makeFakeCliScript(
      "fake-claude",
      `import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
let stdin = "";
process.stdin.on("data", (c) => { stdin += c.toString("utf8"); });
process.stdin.on("end", () => {
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cwd: process.cwd(), args, stdin: stdin.trim() }) + "\\n");
  const resumeIdx = args.indexOf("--resume");
  const resumeId = resumeIdx >= 0 ? args[resumeIdx + 1] : null;
  if (resumeId === "stale-sess") {
    process.stdout.write(JSON.stringify({ type: "result", is_error: true, errors: ["session not found"] }) + "\\n");
    return;
  }
  const nextSession = resumeId ? resumeId : (stdin.includes("第三问") ? "claude-sess-fresh" : "claude-sess-42");
  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: nextSession }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "assistant",
    message: {
      id: "msg-1",
      content: [
        { type: "tool_use", id: "t-native", name: "Edit", input: { file: "a.ts" } },
        { type: "tool_use", id: "t-host", name: "mcp__kenfutwork-host__inspect_canvas", input: {} },
      ],
    },
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: "t-native", content: "ok-edit" },
        { type: "tool_result", tool_use_id: "t-host", content: "ok-host" },
      ],
    },
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "assistant",
    message: { id: "msg-2", content: [{ type: "text", text: resumeId ? "resumed-reply" : "fresh-reply" }] },
  }) + "\\n");
  process.stdout.write(JSON.stringify({
    type: "result",
    session_id: nextSession,
    is_error: false,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) + "\\n");
});`,
    );

    const history: HarnessContextMessage[] = [];
    const provider = createClaudeCodeHarnessProvider(() => ({
      explicitCliPath: scriptPath,
      authMode: "native",
    }));
    const makeCtx = (runId: string): AgentProviderContext => ({
      systemPrompt: "host instructions",
      instanceId: "inst-1",
      conversationId: "conv-claude",
      threadId: "thread-claude",
      runId,
      sessionId: "sess-1",
      workingDirectory: workDir,
      additionalDirectories: [
        { path: roDir, access: "read-only" },
        { path: rwDir, access: "read-write" },
      ],
      sandboxMode: "workspace-write",
      planEnabled: false,
      externalNativeTools: true,
      tools: {
        catalog: [
          {
            name: "inspect_canvas",
            description: "Inspect canvas",
            parameters: { type: "object", properties: {} },
          },
        ],
        execute: async () => ({ ok: true }),
      },
      context: {
        append: async (msg) => {
          history.push(msg);
        },
        readMessages: async () => [...history],
      },
    });

    // 第一轮：acceptEdits 下仅可写附加目录进入 --add-dir，只读目录不被提权
    const s1 = await provider.open(makeCtx("run-c1"));
    const ev1: StreamEvent[] = [];
    for await (const e of s1.stream({ messages: [{ content: "第一问" }] })) {
      ev1.push(e);
    }
    expect(
      ev1.filter(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName === "Edit" &&
          e.source === "external-native",
      ),
    ).toHaveLength(2);
    expect(
      ev1.some(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName.includes("inspect_canvas"),
      ),
    ).toBe(false);

    // 第二轮自动 --resume 且不重复回灌第一轮历史
    const s2 = await provider.open(makeCtx("run-c2"));
    const ev2: StreamEvent[] = [];
    for await (const e of s2.stream({ messages: [{ content: "第二问" }] })) {
      ev2.push(e);
    }
    expect(
      ev2.some(
        (e) => e.type === "message.delta" && e.delta === "resumed-reply",
      ),
    ).toBe(true);

    const calls = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map(
        (line) =>
          JSON.parse(line) as { cwd: string; args: string[]; stdin: string },
      );
    expect(calls).toHaveLength(2);
    const firstCall = calls[0];
    const secondCall = calls[1];
    expect(firstCall).toBeDefined();
    expect(secondCall).toBeDefined();
    expect(await realpath(firstCall?.cwd ?? "")).toBe(realWorkDir);
    expect(firstCall?.args).toContain("--permission-mode");
    expect(firstCall?.args).toContain("acceptEdits");
    expect(firstCall?.args).toContain(rwDir);
    expect(firstCall?.args).not.toContain(roDir);
    expect(firstCall?.args).toContain("--allowedTools");
    expect(firstCall?.args).toContain("mcp__kenfutwork-host__*");
    expect(firstCall?.args).not.toContain("--resume");

    expect(secondCall?.args).toContain("--resume");
    expect(secondCall?.args).toContain("claude-sess-42");
    expect(secondCall?.stdin).not.toContain("Earlier Conversation");
    expect(secondCall?.stdin).toContain("第二问");
  });

  it("Codex 驱动按沙箱档位严控越界审批、绑定真实 cwd、透传原生工具并支持同指纹 thread/resume 续聊", async () => {
    const workDir = await makeTempDir("kfw-codex-work-");
    const realWorkDir = await realpath(workDir);
    const logPath = join(workDir, "codex-rpc.jsonl");
    const { scriptPath } = await makeFakeCliScript(
      "fake-codex",
      `import { appendFileSync } from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingApprovalResolve = null;
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.result && pendingApprovalResolve) {
    const r = pendingApprovalResolve;
    pendingApprovalResolve = null;
    r(msg.result);
    return;
  }
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cwd: process.cwd(), method: msg.method, params: msg.params }) + "\\n");
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
  } else if (msg.method === "thread/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "codex-thr-1" } } });
  } else if (msg.method === "thread/resume") {
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: msg.params.threadId } } });
  } else if (msg.method === "turn/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    // 向宿主发起一次越出沙箱的审批请求
    const decision = await new Promise((resolve) => {
      pendingApprovalResolve = resolve;
      send({ jsonrpc: "2.0", id: 900, method: "item/commandExecution/requestApproval", params: { command: "rm -rf /outside" } });
    });
    appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ approvalDecision: decision.decision }) + "\\n");
    send({ jsonrpc: "2.0", method: "item/started", params: { item: { id: "cmd-1", type: "commandExecution", command: "pnpm test" } } });
    send({ jsonrpc: "2.0", method: "item/completed", params: { item: { id: "cmd-1", type: "commandExecution", status: "completed", exitCode: 0, aggregatedOutput: "pass" } } });
    send({ jsonrpc: "2.0", method: "item/started", params: { item: { id: "host-1", type: "mcpToolCall", server: "kenfutwork_host", tool: "db_query" } } });
    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { itemId: "a-1", delta: "codex:" + decision.decision } });
    send({ jsonrpc: "2.0", method: "turn/completed", params: { turn: { status: "completed" } } });
  }
});`,
    );

    const history: HarnessContextMessage[] = [];
    const provider = createCodexHarnessProvider(() => ({
      explicitCliPath: scriptPath,
      authMode: "native",
    }));
    const makeCtx = (
      runId: string,
      sandboxMode: "read-only" | "workspace-write" | "danger-full-access",
    ): AgentProviderContext => ({
      systemPrompt: "host prompt",
      instanceId: "inst-1",
      conversationId: "conv-codex",
      threadId: "thread-codex",
      runId,
      sessionId: "sess-1",
      workingDirectory: workDir,
      sandboxMode,
      externalNativeTools: true,
      tools: {
        catalog: [
          {
            name: "db_query",
            description: "Query DB",
            parameters: { type: "object", properties: {} },
          },
        ],
        execute: async () => ({}),
      },
      context: {
        append: async (m) => {
          history.push(m);
        },
        readMessages: async () => [...history],
      },
    });

    // 第一轮：workspace-write 下越出沙箱的审批请求必须按 fail-closed 拒绝（decline）
    const s1 = await provider.open(makeCtx("run-x1", "workspace-write"));
    const ev1: StreamEvent[] = [];
    for await (const e of s1.stream({ messages: [{ content: "跑测试" }] })) {
      ev1.push(e);
    }
    expect(
      ev1.some(
        (e) => e.type === "message.delta" && e.delta === "codex:decline",
      ),
    ).toBe(true);
    expect(
      ev1.filter(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName === "commandExecution" &&
          e.source === "external-native",
      ),
    ).toHaveLength(2);
    expect(
      ev1.some(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName === "db_query",
      ),
    ).toBe(false);

    // 第二轮：同 workspace-write 档位触发 thread/resume 续聊
    const s2 = await provider.open(makeCtx("run-x2", "workspace-write"));
    const ev2: StreamEvent[] = [];
    for await (const e of s2.stream({ messages: [{ content: "继续测试" }] })) {
      ev2.push(e);
    }
    expect(
      ev2.some(
        (e) => e.type === "message.delta" && e.delta === "codex:decline",
      ),
    ).toBe(true);

    // 第三轮：danger-full-access 下才允许自动 accept
    const s3 = await provider.open(makeCtx("run-x3", "danger-full-access"));
    const ev3: StreamEvent[] = [];
    for await (const e of s3.stream({
      messages: [{ content: "全权限操作" }],
    })) {
      ev3.push(e);
    }
    expect(
      ev3.some((e) => e.type === "message.delta" && e.delta === "codex:accept"),
    ).toBe(true);

    const entries = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const startEntry = entries.find((e) => e.method === "thread/start");
    expect(await realpath(String(startEntry?.cwd))).toBe(realWorkDir);
    expect(entries.some((e) => e.method === "thread/resume")).toBe(true);
  });

  it("ACP 驱动屏蔽 session/load 历史回放、拒绝越界与只读写请求并过滤宿主桥重复事件", async () => {
    const workDir = await makeTempDir("kfw-acp-work-");
    const realWorkDir = await realpath(workDir);
    const logPath = join(workDir, "acp-rpc.jsonl");
    const { scriptPath } = await makeFakeCliScript(
      "fake-acp",
      `import { appendFileSync } from "node:fs";
import readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
let pendingPerm = null;
rl.on("line", async (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.result && pendingPerm) {
    const r = pendingPerm;
    pendingPerm = null;
    r(msg.result);
    return;
  }
  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ cwd: process.cwd(), method: msg.method, params: msg.params }) + "\\n");
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { agentCapabilities: { loadSession: true, mcpCapabilities: { http: true } } } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-sess-1" } });
  } else if (msg.method === "session/load") {
    // 模拟真实 ACP 协议：session/load 响应前回放历史消息与工具调用
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLAYED_OLD_HISTORY" } } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "old-1", title: "old_tool" } } });
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    const promptText = msg.params?.prompt?.[0]?.text ?? "";
    const targetPath = promptText.includes("越界") ? "/etc/passwd" : ${JSON.stringify(join(workDir, "ok.ts"))};
    const perm = await new Promise((resolve) => {
      pendingPerm = resolve;
      send({
        jsonrpc: "2.0",
        id: 77,
        method: "session/request_permission",
        params: {
          toolCall: { kind: "edit", locations: [{ path: targetPath }] },
          options: [
            { optionId: "opt-always", kind: "allow_always" },
            { optionId: "opt-allow", kind: "allow_once" },
            { optionId: "opt-reject", kind: "reject_once" },
          ],
        },
      });
    });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "n1", title: "native_grep" } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "n1", status: "completed" } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call", toolCallId: "h1", title: "db_query" } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "tool_call_update", toolCallId: "h1", status: "completed" } } });
    send({ jsonrpc: "2.0", method: "session/update", params: { update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "perm:" + perm.outcome.optionId } } } });
    send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
  }
});`,
    );

    const spec: AcpDriverSpec = {
      id: "test-acp",
      displayName: "Test ACP",
      iconKind: "acp",
      cliNames: [],
      spawnArgs: () => [],
      loginHint: "",
      authModes: ["native"],
    };
    const history: HarnessContextMessage[] = [];
    const provider = createAcpHarnessProvider(spec, () => ({
      explicitCliPath: scriptPath,
      authMode: "native",
    }));
    const makeCtx = (
      runId: string,
      planEnabled: boolean,
    ): AgentProviderContext => ({
      systemPrompt: "host prompt",
      instanceId: "inst-1",
      conversationId: "conv-acp",
      threadId: "thread-acp",
      runId,
      sessionId: "sess-1",
      workingDirectory: workDir,
      sandboxMode: planEnabled ? "read-only" : "workspace-write",
      planEnabled,
      externalNativeTools: true,
      tools: {
        catalog: [
          {
            name: "db_query",
            description: "Query DB",
            parameters: { type: "object", properties: {} },
          },
        ],
        execute: async () => ({}),
      },
      context: {
        append: async (m) => {
          history.push(m);
        },
        readMessages: async () => [...history],
      },
    });

    // 第一轮工作区写模式：允许工作区内 edit，且只选 allow_once（绝不选 allow_always）
    const s1 = await provider.open(makeCtx("run-a1", false));
    const ev1: StreamEvent[] = [];
    for await (const e of s1.stream({
      messages: [{ content: "修改工作区文件" }],
    })) {
      ev1.push(e);
    }
    expect(
      ev1.some(
        (e) => e.type === "message.delta" && e.delta === "perm:opt-allow",
      ),
    ).toBe(true);
    expect(
      ev1.filter(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName === "native_grep" &&
          e.source === "external-native",
      ),
    ).toHaveLength(2);
    expect(
      ev1.some(
        (e) =>
          (e.type === "tool.started" || e.type === "tool.completed") &&
          e.toolName === "db_query",
      ),
    ).toBe(false);

    // 第二轮同权限模式：触发 session/load 续聊，验证历史回放被彻底屏蔽，且越界路径被拒
    const s2 = await provider.open(makeCtx("run-a2", false));
    const ev2: StreamEvent[] = [];
    for await (const e of s2.stream({ messages: [{ content: "越界写入" }] })) {
      ev2.push(e);
    }
    expect(
      ev2.some(
        (e) => e.type === "message.delta" && e.delta === "perm:opt-reject",
      ),
    ).toBe(true);
    expect(
      ev2.some(
        (e) =>
          e.type === "message.delta" &&
          e.delta.includes("REPLAYED_OLD_HISTORY"),
      ),
    ).toBe(false);
    expect(
      ev2.some((e) => e.type === "tool.started" && e.toolName === "old_tool"),
    ).toBe(false);
    // 宿主存储中本轮 assistant 内容不包含回放旧历史
    expect(JSON.stringify(history.at(-1))).not.toContain(
      "REPLAYED_OLD_HISTORY",
    );

    // 第三轮计划模式：拒绝写权限
    const s3 = await provider.open(makeCtx("run-a3", true));
    const ev3: StreamEvent[] = [];
    for await (const e of s3.stream({ messages: [{ content: "只读分析" }] })) {
      ev3.push(e);
    }
    expect(
      ev3.some(
        (e) => e.type === "message.delta" && e.delta === "perm:opt-reject",
      ),
    ).toBe(true);

    const entries = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const newEntry = entries.find((e) => e.method === "session/new");
    expect(await realpath(String(newEntry?.cwd))).toBe(realWorkDir);
    expect(entries.some((e) => e.method === "session/load")).toBe(true);
  });

  it("isHostBridgeToolName 识别 OpenCode 单下划线前缀，且 claude-code host-provider 清理旧令牌环境变量", async () => {
    const { isHostBridgeToolName } = await import("../provider-contract.js");
    expect(isHostBridgeToolName("kenfutwork-host_db_query")).toBe(true);
    expect(isHostBridgeToolName("kenfutwork_host_inspect_canvas")).toBe(true);
    expect(isHostBridgeToolName("mcp__kenfutwork-host__db_query")).toBe(true);
    expect(isHostBridgeToolName("Read")).toBe(false);

    const { OPENMAUSBOT_ACP_SPECS } = await import("./drivers/acp-specs.js");
    const opencodeSpec = OPENMAUSBOT_ACP_SPECS.find(
      (item) => item.id === "opencode",
    );
    const prepared = await opencodeSpec?.prepareHostProviderLaunch?.({
      protocol: "openai-compatible",
      baseUrl: "http://127.0.0.1:9999/v1",
      apiKey: "kfw-key",
      model: "glm-5",
      env: {},
    });
    const parsed = JSON.parse(prepared?.env?.OPENCODE_CONFIG_CONTENT ?? "{}");
    expect(parsed.provider.kenfutwork.models["glm-5"]).toMatchObject({
      tool_call: true,
      reasoning: true,
    });

    const workDir = await makeTempDir("kfw-claude-env-");
    const envLog = join(workDir, "env.json");
    const { scriptPath } = await makeFakeCliScript(
      "fake-claude-env",
      `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({
  apiKey: process.env.ANTHROPIC_API_KEY ?? null,
  baseUrl: process.env.ANTHROPIC_BASE_URL ?? null,
  authToken: process.env.ANTHROPIC_AUTH_TOKEN ?? null,
  oauthToken: process.env.CLAUDE_CODE_OAUTH_TOKEN ?? null,
}));
process.stdout.write(JSON.stringify({ type: "result", is_error: false }) + "\\n");`,
    );
    const provider = createClaudeCodeHarnessProvider(() => ({
      explicitCliPath: scriptPath,
      authMode: "host-provider",
      hostProvider: {
        apiKey: "sk-host-only",
        baseUrl: "http://127.0.0.1:12345",
        model: "claude-test",
      },
      env: {
        ...process.env,
        ANTHROPIC_AUTH_TOKEN: "stale-auth-token",
        CLAUDE_CODE_OAUTH_TOKEN: "stale-oauth-token",
      },
    }));
    const session = await provider.open({
      systemPrompt: "",
      runId: "run-env-1",
      sessionId: "sess-env-1",
      conversationId: "conv-env-1",
      workingDirectory: workDir,
      tools: { catalog: [], execute: async () => ({}) },
    });
    for await (const _e of session.stream({
      messages: [{ content: "check env" }],
    })) {
      /* drain */
    }
    const captured = JSON.parse(await readFile(envLog, "utf8")) as Record<
      string,
      string | null
    >;
    expect(captured).toEqual({
      apiKey: "sk-host-only",
      baseUrl: "http://127.0.0.1:12345",
      authToken: null,
      oauthToken: null,
    });
  });
});
