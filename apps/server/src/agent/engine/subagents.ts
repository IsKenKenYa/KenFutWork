import { createHash, randomUUID } from "node:crypto";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type InstanceSettings,
} from "@kenfutwork/shared";
import { z } from "zod";
import type { LlmClient } from "../../providers/llm/types.js";
import { redactSecrets } from "../../utils/redact-secrets.js";
import {
  type BackgroundTaskSettleOutcome,
  createBackgroundTaskRegistry,
} from "../background-tasks.js";
import {
  resolveSubagentDefinitions,
  type SubagentDefinition,
} from "../subagent-definitions.js";
import {
  buildToolResultOffloadNotice,
  type ToolResultOffloadWriter,
} from "../tool-result-offload-writer.js";
import { interruptible, runEngineTurn } from "./loop.js";
import type {
  EnginePlugin,
  EngineRunContext,
  EngineStreamEvent,
  EngineTool,
  EngineToolResult,
} from "./types.js";

type ModelRoute = { model?: string; reasoningLevel?: string };
export type EngineAgentIdentity = {
  agentName: string;
  agentId: string;
  agentCallId: string;
};
export interface FirstPartySubagentOptions {
  disableDispatch?: boolean;
  disableReadHistory?: boolean;
  definitions?: readonly (SubagentDefinition & ModelRoute)[];
  subagentModelOverrides?: InstanceSettings["subagentModelOverrides"];
  resolveModel?: (route: ModelRoute) => LlmClient | Promise<LlmClient>;
  maxTurns?: number;
  subagentMaxDepth?: number;
  subagentMaxConcurrency?: number;
  dispatchGate?: (
    definition: SubagentDefinition,
  ) => { allowed: true } | { allowed: false; reason: string };
  offloadMaxChars?: number;
  writer?: ToolResultOffloadWriter;
  executeBackground?: (
    command: string,
    options: { signal: AbortSignal; toolCallId: string },
  ) => Promise<EngineToolResult>;
  executeTimeoutMs?: number;
}

const taskIdSchema = z.string().regex(/^task_[a-f0-9-]+$/u);
const description = z.string().trim().min(1);
const dispatchArgs = z.object({
  subagent_type: z.string().min(1),
  description,
});
const taskArgs = dispatchArgs
  .partial({ subagent_type: true })
  .extend({ resume_task_id: taskIdSchema.optional() });
const resumeArgs = z.object({ resume_task_id: taskIdSchema, description });
const dispatchNames = new Set(["task", "task_background", "task_resume"]);
const filesystemToolNames = {
  ls: "List",
  read_file: "Read",
  glob: "Glob",
  grep: "Grep",
};
const activeChildren = new Set<string>();
const taskStateType = "task_state";
type DispatchTool = "task" | "task_background" | "task_resume";
export type FirstPartyToolAuthorization = (
  name: string,
  args: Record<string, unknown>,
  definition?: SubagentDefinition,
) => void | Promise<void>;
const errorText = (error: unknown) =>
  redactSecrets(error instanceof Error ? error.message : String(error));

function defineTool<T extends z.ZodType>(
  name: string,
  description: string,
  schema: T,
  execute: (
    args: z.output<T>,
    context: EngineRunContext,
    callId: string,
  ) => Promise<EngineToolResult>,
): EngineTool {
  const { $schema: _, ...parameters } = z.toJSONSchema(schema);
  return {
    name,
    description,
    parameters,
    execute: (args, ctx, call) => execute(schema.parse(args), ctx, call.id),
  };
}

function headAndTail(text: string, maxChars: number) {
  if (text.length <= maxChars) return text;
  const separator = "\n…\n";
  if (maxChars <= separator.length) return text.slice(0, maxChars);
  const budget = maxChars - separator.length;
  const head = Math.ceil(budget / 2);
  return `${text.slice(0, head).replace(/[\uD800-\uDBFF]$/u, "")}${separator}${text.slice(text.length - (budget - head)).replace(/^[\uDC00-\uDFFF]/u, "")}`;
}

function childThread(parentThreadId: string, taskId: string) {
  return `engine-child:${createHash("sha256")
    .update(JSON.stringify([parentThreadId, taskId]))
    .digest("hex")}`;
}

async function taskState(context: EngineRunContext, taskId: string) {
  const threadId = childThread(context.threadId, taskId);
  const { headEventId } = await context.eventStore.captureReference(threadId);
  const state = headEventId
    ? (
        await context.eventStore.readOriginalHistory(threadId, 0, Infinity, {
          headEventId,
        })
      )
        .reverse()
        .find((event) => event.type === taskStateType)?.payload
    : undefined;
  return { threadId, headEventId, state };
}

function reportText(result: Awaited<ReturnType<typeof runEngineTurn>>) {
  if (result.reason !== "stop" && result.reason !== "length")
    throw new Error(result.detail ?? `子代理未完成：${result.reason}`);
  const message = result.messages.at(-1);
  const text =
    message?.role === "assistant"
      ? message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("\n")
      : "";
  if (!text.trim()) throw new Error("子代理未返回结论。");
  return text;
}

async function childModel(
  options: FirstPartySubagentOptions,
  definition: SubagentDefinition & ModelRoute,
  parent: LlmClient,
) {
  const override = options.subagentModelOverrides?.[definition.name];
  const model = override?.model ?? definition.model;
  const reasoningLevel = override?.reasoningLevel ?? definition.reasoningLevel;
  if (model === undefined && reasoningLevel === undefined)
    return { llm: parent, routed: false };
  if (!options.resolveModel) throw new Error("未装配子代理模型解析器。");
  return {
    llm: await options.resolveModel({
      ...(model === undefined ? {} : { model }),
      ...(reasoningLevel === undefined ? {} : { reasoningLevel }),
    }),
    routed: true,
  };
}

function childHostTools(
  definition: SubagentDefinition,
  hostTools: readonly EngineTool[],
) {
  const allowed = new Set(definition.tools);
  const filesystemNames = new Set(
    definition.filesystemTools?.flatMap((name) => [
      name,
      filesystemToolNames[name].toLowerCase(),
    ]),
  );
  // Code 文件目录没有独立的 List 时，已授权的 Glob 也能枚举目录。
  if (
    filesystemNames.has("ls") &&
    !hostTools.some(({ name }) => ["ls", "list"].includes(name.toLowerCase()))
  )
    filesystemNames.add("glob");
  return hostTools.filter(
    ({ name }) =>
      (allowed.has(name) || filesystemNames.has(name.toLowerCase())) &&
      name !== "task_output" &&
      !dispatchNames.has(name),
  );
}

type RunToolsOptions = FirstPartySubagentOptions & {
  preset: "code" | "design";
  hostTools?: readonly EngineTool[];
  authorizeTool?: FirstPartyToolAuthorization;
  extensions?: (identity: EngineAgentIdentity) => {
    tools: readonly EngineTool[];
    plugins: readonly EnginePlugin[];
  };
  plugins?: (
    identity: EngineAgentIdentity,
    routed: boolean,
    bundledTools: readonly EngineTool[],
    extensions?: readonly EnginePlugin[],
  ) => readonly EnginePlugin[];
  modelRequestPlugins?: (
    identity: EngineAgentIdentity,
    routed: boolean,
    purpose: import("@kenfutwork/shared").ModelCallPurpose,
  ) => readonly EnginePlugin[];
  emitChild?: (event: EngineStreamEvent, identity: EngineAgentIdentity) => void;
};

type ChildRunInput = {
  definition: SubagentDefinition & ModelRoute;
  context: EngineRunContext;
  callId: string;
  threadId: string;
  taskId: string;
  description: string;
  signal: AbortSignal;
  depth: number;
};

async function executeChildTurn(
  options: RunToolsOptions,
  input: ChildRunInput,
  toolsAt: (depth: number) => EngineTool[],
) {
  const { definition, context, callId, threadId, signal, depth } = input;
  signal.throwIfAborted();
  const { llm, routed } = await interruptible(
    () => childModel(options, definition, context.llm),
    signal,
  );
  const identity = {
    agentName: definition.name,
    agentId: threadId,
    agentCallId: callId,
  };
  const hostTools = childHostTools(definition, options.hostTools ?? []);
  const extensions = options.extensions?.(identity);
  const bundledTools = [...toolsAt(depth + 1), ...(extensions?.tools ?? [])];
  return runEngineTurn({
    instanceId: context.instanceId,
    threadId,
    eventStore: context.eventStore,
    llm,
    systemPrompt: definition.systemPrompt,
    ...(options.maxTurns === undefined ? {} : { maxTurns: options.maxTurns }),
    signal,
    tools: [...hostTools, ...bundledTools],
    plugins:
      options.plugins?.(identity, routed, bundledTools, extensions?.plugins) ??
      extensions?.plugins ??
      [],
    ...(options.modelRequestPlugins
      ? {
          modelRequestPlugins: (purpose) =>
            options.modelRequestPlugins?.(identity, routed, purpose) ?? [],
        }
      : {}),
    initialMessages: [{ role: "user", content: input.description }],
    emit: (event) => options.emitChild?.(event, identity),
  });
}

export function createFirstPartyRunTools(options: RunToolsOptions) {
  const definitions = (
    options.definitions ?? resolveSubagentDefinitions(options.preset)
  ).filter((def) => def.preset === "shared" || def.preset === options.preset);
  const registry = createBackgroundTaskRegistry({
    maxConcurrent:
      options.subagentMaxConcurrency ??
      AGENT_GOVERNANCE_DEFAULTS.subagentMaxConcurrency,
    idFactory: () => `task_${randomUUID()}`,
  });
  const maxDepth =
    options.subagentMaxDepth ?? AGENT_GOVERNANCE_DEFAULTS.subagentMaxDepth;
  const maxChars =
    options.offloadMaxChars ??
    AGENT_GOVERNANCE_DEFAULTS.toolResultOffloadMaxChars;
  const pending = new Set<Promise<void>>();
  const failures: unknown[] = [];
  const toolNames = definitions
    .map(({ name, description }) => `${name}: ${description}`)
    .join("\n");

  function track(work: Promise<unknown>) {
    const tracked = work.then(
      () => {},
      (error: unknown) => {
        failures.push(error);
      },
    );
    pending.add(tracked);
    void tracked.then(() => {
      pending.delete(tracked);
    });
  }

  async function runChild(
    input: ChildRunInput,
  ): Promise<BackgroundTaskSettleOutcome & { offloaded?: true }> {
    const { definition, context, callId, threadId, taskId, signal } = input;
    let outcome: BackgroundTaskSettleOutcome & { offloaded?: true };
    try {
      const result = await executeChildTurn(options, input, toolsAt);
      signal.throwIfAborted();
      const text = reportText(result);
      const notice =
        text.length > maxChars && options.writer
          ? buildToolResultOffloadNotice(
              await options.writer.write(callId, text),
            )
          : undefined;
      signal.throwIfAborted();
      if (notice)
        outcome = {
          status: "completed",
          summary: `${notice}\n\n${headAndTail(text, Math.max(0, maxChars - notice.length - 2))}`,
          offloaded: true,
        };
      else
        outcome = { status: "completed", summary: headAndTail(text, maxChars) };
    } catch (error) {
      outcome = {
        status: signal.aborted ? "canceled" : "failed",
        summary: headAndTail(errorText(error), maxChars) || "子代理未完成。",
      };
    }
    try {
      await context.eventStore.append(threadId, {
        type: taskStateType,
        payload: {
          taskId,
          name: definition.name,
          status: outcome.status,
          summary: outcome.summary,
        },
      });
    } catch (error) {
      registry.settle(taskId, {
        status: "failed",
        summary: "未能保存子代理结果。",
      });
      throw error;
    }
    registry.settle(taskId, outcome);
    return outcome;
  }

  async function dispatch(
    input: z.output<typeof taskArgs>,
    context: EngineRunContext,
    callId: string,
    depth: number,
    tool: DispatchTool,
  ): Promise<EngineToolResult> {
    const resumeId = input.resume_task_id;
    const old = resumeId ? await taskState(context, resumeId) : undefined;
    if (old && !old.state) throw new Error("只可续问当前会话已结束的子代理。");
    const name = old?.state?.name ?? input.subagent_type;
    if (input.subagent_type && input.subagent_type !== name)
      throw new Error("不能更换已保存子代理的角色。");
    const definition = definitions.find((item) => item.name === name);
    if (!definition) throw new Error(`当前运行不提供子代理 ${name ?? ""}。`);
    const verdict = options.dispatchGate?.(definition);
    if (verdict && !verdict.allowed) throw new Error(verdict.reason);
    await options.authorizeTool?.(tool, input, definition);
    const taskId = resumeId ?? `task_${randomUUID()}`;
    const threadId = old?.threadId ?? childThread(context.threadId, taskId);
    const activeKey = `${context.instanceId}/${threadId}`;
    if (activeChildren.has(activeKey)) throw new Error("该子代理仍在运行。");
    const controller = new AbortController();
    const signal = context.signal
      ? AbortSignal.any([controller.signal, context.signal])
      : controller.signal;
    const registered = registry.register({
      kind: "subagent",
      label: `${definition.label} · ${input.description}`,
      callId,
      taskId,
      threadId,
      abort: () => controller.abort(),
    });
    if (!registered.ok) throw new Error(registered.error);
    activeChildren.add(activeKey);
    try {
      signal.throwIfAborted();
      if (!old)
        await context.eventStore.cloneBranch(
          { threadId: context.threadId, headEventId: null },
          threadId,
          { child: true },
        );
      await context.eventStore.append(
        threadId,
        {
          type: taskStateType,
          payload: { taskId, name: definition.name, status: "running" },
        },
        old?.headEventId ?? null,
      );
    } catch (error) {
      activeChildren.delete(activeKey);
      registry.settle(taskId, {
        status: "failed",
        summary: "未能开始子代理。",
      });
      throw error;
    }
    const work = runChild({
      definition,
      context,
      callId,
      threadId,
      taskId,
      description: input.description,
      signal,
      depth,
    }).finally(() => {
      activeChildren.delete(activeKey);
    });
    if (tool === "task_background") {
      track(work);
      return {
        content: `已转为后台任务（taskId=${taskId}）。完成后会自动通知。`,
      };
    }
    const result = await work;
    return {
      content: `${result.summary}\n\n[taskId=${taskId}]`,
      isError: result.status !== "completed",
      ...(result.offloaded ? { offloaded: true } : {}),
    };
  }

  function toolsAt(depth: number): EngineTool[] {
    const tools: EngineTool[] = [];
    if (!options.disableDispatch && definitions.length && depth < maxDepth) {
      tools.push(
        defineTool(
          "task",
          `派生前台子代理；用 resume_task_id 续问。\n${toolNames}`,
          taskArgs,
          (args, ctx, id) => dispatch(args, ctx, id, depth, "task"),
        ),
        defineTool(
          "task_background",
          `派生后台子代理并立即返回任务 ID。\n${toolNames}`,
          dispatchArgs,
          (args, ctx, id) => dispatch(args, ctx, id, depth, "task_background"),
        ),
        defineTool(
          "task_resume",
          "续问已结束的子代理。",
          resumeArgs,
          (args, ctx, id) => dispatch(args, ctx, id, depth, "task_resume"),
        ),
      );
    }
    if (depth !== 0) return tools;
    tools.push(
      defineTool(
        "task_output",
        "查询任务状态与输出，不指定 ID 则列出本轮任务。",
        z.object({ task_id: taskIdSchema.optional() }),
        async ({ task_id }, ctx) => {
          if (!task_id) return { content: JSON.stringify(registry.list()) };
          const live = registry.get(task_id);
          if (live) return { content: JSON.stringify(live) };
          const { threadId, state } = await taskState(ctx, task_id);
          if (!state) throw new Error("当前会话没有这个任务。");
          const interrupted =
            state.status === "running" &&
            !activeChildren.has(`${ctx.instanceId}/${threadId}`);
          return {
            content: JSON.stringify({
              ...state,
              threadId,
              ...(interrupted
                ? { status: "canceled", summary: "子代理运行已中断，可续问。" }
                : {}),
            }),
          };
        },
      ),
      defineTool(
        "write_todos",
        "用完整列表更新任务待办。",
        z.object({
          todos: z.array(
            z.object({
              content: description,
              status: z.enum(["pending", "in_progress", "completed"]),
            }),
          ),
        }),
        async ({ todos }) => ({ content: JSON.stringify({ todos }) }),
      ),
      defineTool(
        "ReadHistory",
        "按事件分页读取当前会话未修剪的原文，offset 从零开始。",
        z.object({ offset: z.int().nonnegative(), limit: z.int().positive() }),
        async ({ offset, limit }, ctx) => ({
          content: JSON.stringify(
            await ctx.eventStore.readOriginalHistory(
              ctx.threadId,
              offset,
              limit,
            ),
          ),
        }),
      ),
    );
    if (options.preset === "code" && options.executeBackground) {
      const execute = options.executeBackground;
      tools.push(
        defineTool(
          "execute_background",
          "后台执行长命令并立即返回任务 ID。",
          z.object({ command: description }),
          async ({ command }, ctx, toolCallId) => {
            const controller = new AbortController();
            const timeout = AbortSignal.timeout(
              options.executeTimeoutMs ??
                AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs,
            );
            const signal = AbortSignal.any(
              ctx.signal
                ? [ctx.signal, controller.signal, timeout]
                : [controller.signal, timeout],
            );
            const registered = registry.register({
              kind: "command",
              label: command,
              abort: () => controller.abort(),
            });
            if (!registered.ok) throw new Error(registered.error);
            const { taskId } = registered;
            const work = interruptible(
              () => execute(command, { signal, toolCallId }),
              signal,
            ).then(
              (result) =>
                registry.settle(taskId, {
                  status: result.isError ? "failed" : "completed",
                  summary:
                    headAndTail(
                      typeof result.content === "string"
                        ? result.content
                        : JSON.stringify(result.content),
                      maxChars,
                    ) || "命令没有输出。",
                }),
              (error: unknown) =>
                registry.settle(taskId, {
                  status: signal.aborted ? "canceled" : "failed",
                  summary: signal.aborted
                    ? timeout.aborted
                      ? "命令超时。"
                      : "命令已取消。"
                    : headAndTail(errorText(error), maxChars) ||
                      "命令执行失败。",
                }),
            );
            track(work);
            return {
              content: `已转为后台命令（taskId=${taskId}）。完成后会自动通知。`,
            };
          },
        ),
      );
    }
    const visible = tools.filter(
      (tool) =>
        !(options.disableReadHistory && tool.name === "ReadHistory") &&
        !(options.disableDispatch && tool.name === "task_output"),
    );
    const authorize = options.authorizeTool;
    return authorize
      ? visible.map((tool) =>
          dispatchNames.has(tool.name)
            ? tool
            : {
                ...tool,
                async execute(args, context, call) {
                  await authorize(tool.name, args);
                  context.signal?.throwIfAborted();
                  return tool.execute(args, context, call);
                },
              },
        )
      : visible;
  }

  return {
    tools: toolsAt(0),
    drainNotifications: () => registry.drainNotifications(),
    hasPending: () => registry.hasPending(),
    abortAll: (reason = "运行已停止") => registry.abortAll(reason),
    async waitForNotification() {
      while (
        !registry.hasNotifications() &&
        registry.hasPending() &&
        pending.size
      )
        await Promise.race(pending);
      if (failures.length) throw failures.shift();
    },
  };
}
