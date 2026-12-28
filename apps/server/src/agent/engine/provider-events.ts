import { randomUUID } from "node:crypto";
import type { StreamEvent } from "@kenfutwork/shared";
import type { RunUsageTotals } from "../../features/usage/run-usage-accumulator.js";
import type {
  LlmContentPart,
  LlmRequest,
  LlmUsage,
} from "../../providers/llm/types.js";
import type { ModelCallUsage, ModelUsageOwner } from "../model-call-usage.js";
import { measureMessages } from "../prompt-composition.js";
import type {
  AgentProviderContext,
  AgentProviderMessage,
} from "../provider-contract.js";
import type { NativeToolProof } from "../tool-execution-receipts.js";
import type { EngineAgentIdentity } from "./subagents.js";
import type {
  EnginePlugin,
  EngineStreamEvent,
  EngineTool,
  EngineToolResult,
} from "./types.js";

export type ToolReceiptObserver = (proof: NativeToolProof) => Promise<void>;

function contentPart(part: Record<string, unknown>): LlmContentPart {
  if (part.type === "text" && typeof part.text === "string")
    return { type: "text", text: part.text };
  if (part.type === "image_url") {
    const url =
      typeof part.image_url === "object" &&
      part.image_url !== null &&
      "url" in part.image_url
        ? part.image_url.url
        : part.image_url;
    if (typeof url === "string") {
      const data = /^data:(image\/[^;,]+);base64,([\s\S]+)$/u.exec(url);
      return data?.[1] && data[2]
        ? { type: "image", mimeType: data[1], data: data[2] }
        : { type: "image", mimeType: "image/*", url };
    }
  }
  const mimeType = part.mimeType ?? part.mime_type;
  if (
    part.type === "image" &&
    typeof mimeType === "string" &&
    typeof part.data === "string"
  )
    return { type: "image", mimeType, data: part.data };
  if (
    (part.type === "document" ||
      (part.type === "file" && part.source_type === "base64")) &&
    mimeType === "application/pdf" &&
    typeof part.data === "string"
  )
    return { type: "document", mimeType, data: part.data };
  return { type: "text", text: JSON.stringify(part) };
}

export function providerMessage({ id, content }: AgentProviderMessage) {
  return {
    role: "user" as const,
    ...(id ? { id } : {}),
    content: typeof content === "string" ? content : content.map(contentPart),
  };
}

export function providerHostTools(
  tools: AgentProviderContext["tools"],
): EngineTool[] {
  return tools.catalog.map((def) => ({
    ...def,
    async execute(args, _context, call) {
      return providerToolResult(await tools.execute(def.name, args, call.id));
    },
  }));
}

export function providerToolResult(value: unknown): EngineToolResult {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : undefined;
  const content = Array.isArray(record?.modelContent)
    ? record.modelContent.map((part) =>
        part && typeof part === "object"
          ? contentPart(part)
          : { type: "text" as const, text: String(part) },
      )
    : typeof value === "string"
      ? value
      : JSON.stringify(value ?? null);
  const output = record?.canonicalOutput ?? record;
  const exitCode =
    output && typeof output === "object" && "exitCode" in output
      ? output.exitCode
      : undefined;
  return {
    content,
    ...(record?.isError === true ? { isError: true } : {}),
    ...(typeof exitCode === "number" ? { exitCode } : {}),
  };
}

export function observeBundledTools(
  tools: readonly EngineTool[],
  envelope: () => { runId: string; timestamp: string },
  observe: ToolReceiptObserver | undefined,
  emit: (event: StreamEvent) => void,
  agent?: EngineAgentIdentity,
): EnginePlugin {
  const names = new Set(tools.map(({ name }) => name));
  const identity = agent
    ? { agentName: agent.agentName, agentCallId: agent.agentCallId }
    : {};
  const publish = async (event: NativeToolProof["events"][number]) => {
    await observe?.({
      events: [event],
      registered: false,
      toolCallId: event.toolCallId,
      toolName: event.toolName,
    });
    emit(event);
  };
  return {
    async onUnavailableTool(call, result) {
      if (names.has(call.name)) return; // bundled lifecycle already reports this result
      const base = {
        ...envelope(),
        ...identity,
        toolName: call.name,
        toolCallId: call.id,
      };
      const events = [
        { ...base, type: "tool.started" as const },
        {
          ...base,
          type: "tool.completed" as const,
          status: "error" as const,
          outputText: toolText(result),
        },
      ];
      // Never mark a rejected call as a bundled tool or as actual execution.
      await observe?.({
        events,
        registered: true,
        toolCallId: call.id,
        toolName: call.name,
      });
      for (const event of events) emit(event);
    },
    async beforeToolCall(call) {
      if (!names.has(call.name)) return;
      await publish({
        ...envelope(),
        ...identity,
        type: "tool.started",
        toolName: call.name,
        toolCallId: call.id,
        input: call.arguments,
      });
    },
    async afterToolCall(call, result) {
      if (!names.has(call.name)) return;
      await publish({
        ...envelope(),
        ...identity,
        type: "tool.completed",
        toolName: call.name,
        toolCallId: call.id,
        status: result.isError ? "error" : "success",
        outputText: toolText(result),
      });
    },
  };
}

function toolText({ content }: EngineToolResult) {
  return typeof content === "string"
    ? content
    : content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
}

function sum(totals: RunUsageTotals, usage: RunUsageTotals) {
  totals.inputTokens += usage.inputTokens;
  totals.outputTokens += usage.outputTokens;
  if (usage.cachedInputTokens !== undefined)
    totals.cachedInputTokens =
      (totals.cachedInputTokens ?? 0) + usage.cachedInputTokens;
}

export function createUsageReporter(
  context: AgentProviderContext,
  envelope: () => { runId: string; timestamp: string },
) {
  const calls = new Map<
    string,
    ModelCallUsage & { agentCallId: string | undefined }
  >();
  const identities = new WeakMap<LlmRequest, string>();
  return ({
    usage,
    request,
    modelCallId: observedId,
    agent,
    owner,
    durationMs,
    emit,
  }: {
    usage: LlmUsage;
    request: LlmRequest;
    modelCallId?: string | undefined;
    agent?: EngineAgentIdentity | undefined;
    owner?: ModelUsageOwner | undefined;
    durationMs?: number | undefined;
    emit: (event: StreamEvent) => void;
  }) => {
    const { inputTokens, outputTokens, cachedInputTokens } = usage;
    if (
      [inputTokens, outputTokens, cachedInputTokens].some(
        (value) =>
          value !== undefined && (!Number.isSafeInteger(value) || value < 0),
      )
    )
      return;
    const validDurationMs =
      durationMs !== undefined &&
      Number.isSafeInteger(durationMs) &&
      durationMs > 0
        ? durationMs
        : undefined;
    const modelCallId = observedId ?? identities.get(request) ?? randomUUID();
    identities.set(request, modelCallId);
    const next: ModelCallUsage = {
      modelCallId,
      inputTokens,
      outputTokens,
      ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
      ...(agent ? { agentName: agent.agentName, agentId: agent.agentId } : {}),
      ...(owner ? { owner } : {}),
      ...(validDurationMs === undefined ? {} : { durationMs: validDurationMs }),
    };
    const old = calls.get(modelCallId);
    if (
      old &&
      old.inputTokens === inputTokens &&
      old.outputTokens === outputTokens &&
      old.cachedInputTokens === cachedInputTokens &&
      old.durationMs === validDurationMs
    )
      return;
    calls.set(modelCallId, { ...next, agentCallId: agent?.agentCallId });
    const host = context.onUsage?.(next);
    const total: RunUsageTotals = { inputTokens: 0, outputTokens: 0 };
    const child: RunUsageTotals = { inputTokens: 0, outputTokens: 0 };
    let runSpeedOutputTokens = 0;
    let runSpeedDurationMs = 0;
    for (const call of calls.values()) {
      if (!host) sum(total, call);
      if (agent && call.agentCallId === agent.agentCallId) sum(child, call);
      if (
        !call.agentCallId &&
        call.outputTokens > 0 &&
        call.durationMs !== undefined &&
        call.durationMs > 0
      ) {
        runSpeedOutputTokens += call.outputTokens;
        runSpeedDurationMs += call.durationMs;
      }
    }
    const run = host ?? total;
    emit({
      ...envelope(),
      type: "run.usage",
      modelCallId,
      inputTokens,
      outputTokens,
      ...(cachedInputTokens === undefined ? {} : { cachedInputTokens }),
      runInputTokens: run.inputTokens,
      runOutputTokens: run.outputTokens,
      ...(run.cachedInputTokens === undefined
        ? {}
        : { runCachedInputTokens: run.cachedInputTokens }),
      ...(validDurationMs === undefined ? {} : { durationMs: validDurationMs }),
      ...(runSpeedDurationMs > 0
        ? { runSpeedOutputTokens, runSpeedDurationMs }
        : {}),
      ...(agent
        ? {
            agentCallId: agent.agentCallId,
            agentInputTokens: child.inputTokens,
            agentOutputTokens: child.outputTokens,
            ...(child.cachedInputTokens === undefined
              ? {}
              : { agentCachedInputTokens: child.cachedInputTokens }),
          }
        : {}),
      ...(owner?.contextWindowTokens
        ? { contextWindowTokens: owner.contextWindowTokens }
        : {}),
      ...(owner?.maxOutputTokens
        ? { maxOutputTokens: owner.maxOutputTokens }
        : {}),
      composition: [
        ...measureMessages(
          request.systemPrompt + (request.dynamicSystemContext ?? ""),
          request.messages,
        ),
        ...(context.toolComposition ?? [
          {
            label: "系统工具",
            chars: JSON.stringify([
              ...(request.tools ?? []),
              ...(request.dynamicTools ?? []),
            ]).length,
          },
        ]),
      ],
    });
  };
}

export function createDeltaReporter(
  envelope: () => { runId: string; timestamp: string },
  emit: (event: StreamEvent) => void,
) {
  const messages = new Map<
    string,
    { id: string; text: boolean; thinking: boolean }
  >();
  return (event: EngineStreamEvent, identity?: EngineAgentIdentity) => {
    if (
      event.type !== "done" &&
      event.type !== "text_delta" &&
      event.type !== "thinking_delta"
    )
      return;
    const key = identity?.agentCallId ?? "";
    const message = messages.get(key) ?? {
      id: randomUUID(),
      text: false,
      thinking: false,
    };
    const send = (type: "message.delta" | "thinking.delta", delta: string) => {
      if (!delta) return;
      emit({
        ...envelope(),
        type,
        messageId: message.id,
        delta,
        ...(identity
          ? { agentName: identity.agentName, agentCallId: identity.agentCallId }
          : {}),
      });
    };
    if (event.type === "done") {
      const content = event.assistantMessage.content;
      if (!message.thinking)
        send(
          "thinking.delta",
          content
            .flatMap((part) =>
              part.type === "thinking" && !part.redacted ? [part.text] : [],
            )
            .join(""),
        );
      if (!message.text)
        send(
          "message.delta",
          content
            .flatMap((part) => (part.type === "text" ? [part.text] : []))
            .join(""),
        );
      messages.delete(key);
    } else if (event.type === "text_delta" || event.type === "thinking_delta") {
      const isText = event.type === "text_delta";
      if (event.delta) message[isText ? "text" : "thinking"] = true;
      messages.set(key, message);
      send(isText ? "message.delta" : "thinking.delta", event.delta);
    }
  };
}
