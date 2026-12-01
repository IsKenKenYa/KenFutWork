import {
  createResourceDisposer,
  type ResourceDisposer,
} from "../../kernel/disposal.js";

import type {
  ToolDefinition,
  ToolExecutionContext,
} from "../../kernel/types.js";
import {
  type CompatCommandContribution,
  type CompatHostDeps,
  CompatLoadError,
  type CompatLoadResult,
} from "./compat-context.js";
import type { PluginCommandHandler } from "./plugin-contributions.js";

/**
 * Pi 扩展兼容适配器（互操作缝的 Service Provider 侧）。
 *
 * Pi 的扩展入口是 `export default function (pi) { pi.registerTool(...); pi.on(...) }`，
 * 与 dsh 的 `apply(ctx)` 形状不同，故单独一条加载路径；两者共用同一套内核注册表、
 * 权限审批与执行作用域——适配器不新建第二套注册表。
 *
 * 事件翻译（Pi → 本内核最小事件缝，DEC-1）：
 * - `before_agent_start` → `pre-step`：返回值里的提示文本追加到本次输入（前置钩子）；
 * - `tool_call` → `tool-pre-execute`：返回 `{ block: true, reason }` 即拒绝执行；
 * - `turn_end` → `turn-stopping`（串行钩子，只做收尾）；
 * - `tool_result`：由本适配器的工具包装层在每次插件工具执行后派发（内核没有工具结果后的
 *   事件缝），故只覆盖本插件注册的工具，宿主内置工具不在此列。
 *
 * 工具执行效果：Pi 扩展可经 `annotations.readOnlyHint` / `readOnly` 声明只读；
 * 未声明按 `execute`（未知效果默认人审，与 MCP 工具同口径）。
 */

interface PiToolDefinitionLike {
  name?: unknown;
  label?: unknown;
  description?: unknown;
  parameters?: unknown;
  execute?: unknown;
  annotations?: unknown;
  readOnly?: unknown;
}

interface PiCommandOptionsLike {
  description?: unknown;
  handler?: unknown;
}

type PiHandler = (event: unknown, ctx: unknown) => unknown | Promise<unknown>;

const PI_EVENTS = new Set([
  "before_agent_start",
  "tool_call",
  "tool_result",
  "turn_end",
]);

/** 已支持的 Pi 事件 → 内核事件名；`tool_result` 由适配器自身派发，不在表内。 */
const PI_KERNEL_EVENT: Readonly<Record<string, string>> = {
  before_agent_start: "pre-step",
  tool_call: "tool-pre-execute",
  turn_end: "turn-stopping",
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** 从 Pi 返回值里取提示文本（`{ systemPrompt }` 或裸字符串）。 */
function promptTextOf(result: unknown): string {
  if (typeof result === "string") return result.trim();
  const record = asRecord(result);
  return asString(record?.systemPrompt).trim();
}

/** Pi 工具结果的内容块 → 本项目工具返回值（只认文本块，错误结果转抛错）。 */
function normalizePiToolResult(value: unknown): unknown {
  const record = asRecord(value);
  if (!record || !Array.isArray(record.content)) return value;
  const text = record.content
    .map((block) => {
      const item = asRecord(block);
      return item?.type === "text" && typeof item.text === "string"
        ? item.text
        : "";
    })
    .filter(Boolean)
    .join("\n");
  if (record.isError === true) {
    throw new Error(text || "插件工具执行失败。");
  }
  if (record.structuredContent !== undefined) {
    return record.structuredContent;
  }
  return text;
}

function normalizeToolDefinition(
  raw: unknown,
  label: string,
  onResult: (info: {
    toolName: string;
    toolCallId: string;
    input: unknown;
    result: unknown;
    isError: boolean;
  }) => Promise<unknown>,
): ToolDefinition {
  const record = asRecord(raw as PiToolDefinitionLike);
  if (!record) {
    throw new CompatLoadError(
      `${label}：pi.registerTool 的入参不是对象。`,
      "tool_invalid",
    );
  }
  const name = asString(record.name).trim();
  if (!name) {
    throw new CompatLoadError(
      `${label}：Pi 工具定义缺少 name。`,
      "tool_invalid",
    );
  }
  if (typeof record.execute !== "function") {
    throw new CompatLoadError(
      `${label}：Pi 工具 ${name} 缺少 execute 函数。`,
      "tool_invalid",
    );
  }
  const annotations = asRecord(record.annotations);
  const readOnly =
    annotations?.readOnlyHint === true || record.readOnly === true;
  const parameters = asRecord(record.parameters) ?? {
    type: "object",
    properties: {},
  };
  const description = asString(record.description) || name;
  const piExecute = record.execute as (
    toolCallId: string,
    params: unknown,
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: unknown,
  ) => unknown | Promise<unknown>;

  return {
    name,
    description,
    scope: "shared",
    exposure: "deferred",
    access: readOnly ? "read" : "execute",
    parameters,
    execute: async (args, execCtx: ToolExecutionContext) => {
      const toolCallId = execCtx.toolCallId ?? execCtx.runId ?? "";
      const rawResult = await piExecute(
        toolCallId,
        args,
        execCtx.signal,
        undefined,
        piExecutionContext(execCtx),
      );
      // 先派发 tool_result（Pi 对成功/失败结果都会通知），再按最终结果做归一化。
      const replaced = await onResult({
        toolName: name,
        toolCallId,
        input: args,
        result: rawResult,
        isError: asRecord(rawResult)?.isError === true,
      });
      return normalizePiToolResult(
        replaced === undefined ? rawResult : replaced,
      );
    },
  };
}

/** Pi 处理器拿到的上下文：只给执行事实，不暴露内核服务。 */
function piExecutionContext(
  execCtx: ToolExecutionContext,
): Record<string, unknown> {
  return {
    runId: execCtx.runId,
    threadId: execCtx.threadId,
    instanceId: execCtx.instanceId ?? execCtx.actor?.instanceId,
    signal: execCtx.signal,
    hasUI: false,
    cwd: process.cwd(),
  };
}

export interface PiHostDeps extends CompatHostDeps {
  /** 斜杠命令贡献（`pi.registerCommand`）。 */
  commands?: (command: CompatCommandContribution) => () => void;
}

/**
 * 加载一个 Pi 扩展模块命名空间（入口为 `default` 导出的工厂函数）。
 * 与 dsh 适配器一样：装载失败整体回滚，不留下孤儿工具或监听器。
 */
export async function loadPiExtension(
  moduleExports: unknown,
  deps: PiHostDeps,
): Promise<CompatLoadResult> {
  const namespace = asRecord(moduleExports);
  const factory = namespace?.default;
  if (typeof factory !== "function") {
    throw new CompatLoadError(
      `${deps.label}：Pi 扩展模块未导出 default 工厂函数。`,
      "not_a_plugin",
    );
  }

  const pluginName =
    (typeof namespace?.name === "string" && namespace.name) ||
    (typeof factory.name === "string" && factory.name) ||
    deps.label;

  const toolDisposers: Array<() => void> = [];
  const subscriptionDisposers: Array<() => void> = [];
  const commandDisposers: Array<() => void> = [];
  const toolNames: string[] = [];
  /** `tool_result` 处理器不在内核事件缝里，由工具包装层调用。 */
  const toolResultHandlers: PiHandler[] = [];
  /** 卸载后置真：工厂把 `pi` 句柄留在闭包里时，迟到注册一律拒绝。 */
  let disposed = false;
  const ensureActive = (action: string) => {
    if (disposed) {
      throw new Error(`[plugin:${deps.label}] 插件已卸载，不能再${action}。`);
    }
  };

  const onResult = async (info: {
    toolName: string;
    toolCallId: string;
    input: unknown;
    result: unknown;
    isError: boolean;
  }): Promise<unknown> => {
    const raw = asRecord(info.result);
    let content: unknown = raw?.content;
    let replaced: unknown;
    const base: Record<string, unknown> = {
      type: "tool_result",
      toolCallId: info.toolCallId,
      toolName: info.toolName,
      input: info.input,
      isError: info.isError,
    };
    for (const handler of toolResultHandlers) {
      const result = await handler(
        { ...base, ...(content === undefined ? {} : { content }) },
        { cwd: process.cwd(), hasUI: false },
      );
      const patch = asRecord(result);
      if (patch && Array.isArray(patch.content)) {
        content = patch.content;
        replaced = { content, isError: patch.isError === true };
      }
    }
    return replaced;
  };

  const api = {
    registerTool(raw: unknown) {
      ensureActive("注册工具");
      const tool = normalizeToolDefinition(raw, deps.label, onResult);
      const dispose = deps.tools.register(tool);
      toolDisposers.push(dispose);
      toolNames.push(tool.name);
      return dispose;
    },
    on(event: string, handler: PiHandler) {
      ensureActive("订阅事件");
      if (!PI_EVENTS.has(event) || typeof handler !== "function") {
        throw new CompatLoadError(
          `${deps.label}：pi.on 订阅了本适配层不支持的事件 ${String(event)}。`,
          "event_unsupported",
        );
      }
      if (event === "tool_result") {
        toolResultHandlers.push(handler);
        const dispose = () => {
          const index = toolResultHandlers.indexOf(handler);
          if (index >= 0) toolResultHandlers.splice(index, 1);
        };
        subscriptionDisposers.push(dispose);
        return dispose;
      }
      const kernelEvent = PI_KERNEL_EVENT[event];
      if (!kernelEvent) {
        throw new CompatLoadError(
          `${deps.label}：事件 ${event} 没有对应的内核事件。`,
          "event_unsupported",
        );
      }
      const bridge = piEventListener(event, handler);
      const dispose = deps.subscribe(kernelEvent, bridge);
      subscriptionDisposers.push(dispose);
      return dispose;
    },
    registerCommand(name: string, options: PiCommandOptionsLike = {}) {
      ensureActive("登记命令");
      if (!deps.commands) {
        throw new CompatLoadError(
          `${deps.label}：宿主未提供斜杠命令贡献面，无法登记 Pi 命令。`,
          "command_unsupported",
        );
      }
      const description = asString(options.description).trim();
      const handler = options.handler;
      if (handler !== undefined && typeof handler !== "function") {
        throw new CompatLoadError(
          `${deps.label}：pi.registerCommand 的 handler 必须是函数。`,
          "command_invalid",
        );
      }
      // Pi 的 handler 是代码钩子：随命令一起登记，`/name 参数` 派发时由宿主执行。
      // `prompt` 保留为声明面（无 handler 或 handler 无输出时的回退输入）。
      const command: CompatCommandContribution = {
        name: name.trim(),
        description,
        prompt: description || name.trim(),
        ...(typeof handler === "function"
          ? { execute: handler as PluginCommandHandler }
          : {}),
      };
      const dispose = deps.commands(command);
      commandDisposers.push(dispose);
      return dispose;
    },
  };

  const disposeStack: ResourceDisposer[] = [];
  const drain = createResourceDisposer(disposeStack);
  let prepared = false;
  const rollback = (): Promise<void> => {
    disposed = true;
    if (!prepared) {
      prepared = true;
      disposeStack.push(
        ...commandDisposers,
        ...subscriptionDisposers,
        ...toolDisposers,
      );
    }
    return drain();
  };

  try {
    await (factory as (pi: unknown) => unknown)(api);
  } catch (error) {
    await rollback();
    toolNames.length = 0;
    if (error instanceof CompatLoadError) throw error;
    throw new CompatLoadError(
      `${deps.label}：Pi 扩展工厂执行失败：${error instanceof Error ? error.message : String(error)}`,
      "apply_failed",
    );
  }

  return { pluginName, toolNames, dispose: rollback };
}

/** Pi 生命周期事件 → 内核监听器的形状翻译。 */
function piEventListener(
  event: string,
  handler: PiHandler,
): (payload: unknown, next: unknown) => Promise<unknown> {
  const kernelNext =
    (next: unknown) =>
    async (updated: unknown): Promise<unknown> =>
      typeof next === "function"
        ? await (next as (value: unknown) => Promise<unknown>)(updated)
        : updated;

  if (event === "before_agent_start") {
    return async (payload, next) => {
      const record = asRecord(payload) ?? {};
      const input = asString(record.input);
      const result = await handler(
        { type: "before_agent_start", prompt: input, systemPrompt: "" },
        { cwd: process.cwd(), hasUI: false },
      );
      const text = promptTextOf(result);
      const updated = text
        ? { ...record, input: `${input}\n\n${text}` }
        : record;
      return kernelNext(next)(updated);
    };
  }
  if (event === "tool_call") {
    return async (payload, next) => {
      const record = asRecord(payload) ?? {};
      const input = asRecord(record.args) ?? {};
      const result = await handler(
        {
          type: "tool_call",
          toolName: record.toolName,
          toolCallId: record.runId,
          input,
        },
        { cwd: process.cwd(), hasUI: false },
      );
      const decision = asRecord(result);
      if (decision?.block === true) {
        return {
          ...record,
          decision: "deny",
          denyReason: asString(decision.reason) || "插件拒绝该工具调用。",
        };
      }
      // Pi 允许处理器原地改写 `event.input`；这里回写同一份参数对象。
      return kernelNext(next)({ ...record, args: input });
    };
  }
  return async (payload, next) => {
    await handler({ type: event }, { cwd: process.cwd(), hasUI: false });
    return kernelNext(next)(payload);
  };
}
