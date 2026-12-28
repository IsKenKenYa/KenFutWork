import { modelToolName } from "../../utils/tool-name.js";
import {
  mergeInvocationParameters,
  validateInstanceModelExtraBody,
} from "../request-options.js";
import type {
  LlmClient,
  LlmContentPart,
  LlmMessage,
  LlmProtocol,
  LlmRequest,
  LlmStopReason,
  LlmStreamEvent,
  LlmToolCall,
  LlmUsage,
} from "./types.js";

export function parts(content: LlmMessage["content"]): LlmContentPart[] {
  return typeof content === "string"
    ? [{ type: "text", text: content }]
    : content;
}
export function textContent(content: LlmMessage["content"]): string {
  return parts(content)
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("");
}
export function bodyFor(
  request: LlmRequest,
  extraBody?: Record<string, unknown>,
) {
  request.signal?.throwIfAborted();
  validateInstanceModelExtraBody(request.extraBody);
  return mergeInvocationParameters(extraBody ?? {}, request.extraBody ?? {});
}
export function cacheOptions(request: LlmRequest) {
  return request.cacheRetention !== "none" && request.cacheKey
    ? { prompt_cache_key: request.cacheKey.slice(0, 64) }
    : {};
}
export function client(
  protocol: LlmClient["protocol"],
  model: string,
  stream: LlmClient["stream"],
): LlmClient {
  return {
    protocol,
    model,
    stream,
    async complete(request) {
      for await (const event of stream({
        ...request,
        streaming: request.streaming ?? false,
      })) {
        if (event.type === "done") {
          const { type: _, ...result } = event;
          return result;
        }
      }
      throw new Error("LLM stream ended without completion");
    },
  };
}

export function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// 每次请求独立累积内容；工具调用可能按协议索引交错到达。
export class Output {
  constructor(private readonly protocol?: LlmProtocol) {}
  readonly content: LlmContentPart[] = [];
  private readonly originalNames = new Map<string, string>();
  toolDefinitions(request: LlmRequest) {
    const tools = [...(request.tools ?? []), ...(request.dynamicTools ?? [])];
    for (const [index, tool] of tools.entries()) {
      const name = modelToolName(tool.name);
      if (name === tool.name) continue;
      this.originalNames.set(name, tool.name);
      tools[index] = { ...tool, name };
    }
    return tools;
  }
  private readonly tools = new Map<
    number,
    { part: LlmToolCall; raw: string; done: boolean }
  >();
  private usageValue: LlmUsage = { inputTokens: 0, outputTokens: 0 };
  private usageObserved = false;
  get usage() {
    return this.usageValue;
  }
  set usage(value: LlmUsage) {
    if (!isTokenCount(value.inputTokens) || !isTokenCount(value.outputTokens))
      return;
    this.usageObserved = true;
    this.usageValue = value;
  }
  stopReason: LlmStopReason | undefined;
  nativeFinishReason: string | undefined;
  text(
    type: "text" | "thinking",
    delta: string,
    newBlock = false,
  ): LlmStreamEvent {
    const last = this.content.at(-1);
    if (
      !newBlock &&
      last?.type === type &&
      !(last.type === "thinking" && last.redacted)
    )
      last.text += delta;
    else if (type === "thinking" && this.protocol)
      this.content.push({ type, text: delta, protocol: this.protocol });
    else this.content.push({ type, text: delta });
    return { type: type === "text" ? "text_delta" : "thinking_delta", delta };
  }
  signature(signature: string) {
    const last = this.content.at(-1);
    if (last?.type === "thinking" || last?.type === "toolCall") {
      last.signature = (last.signature ?? "") + signature;
      if (this.protocol && !last.protocol) last.protocol = this.protocol;
    }
  }
  tool(index: number, id = "", name = "", delta = ""): LlmStreamEvent {
    let tool = this.tools.get(index);
    if (!tool) {
      tool = {
        part: { type: "toolCall", id: "", name: "", arguments: {} },
        raw: "",
        done: false,
      };
      this.tools.set(index, tool);
      this.content.push(tool.part);
    }
    if (id) tool.part.id = id;
    tool.part.name += name;
    tool.raw += delta;
    return {
      type: "tool_call_delta",
      index,
      id: tool.part.id,
      name: this.originalNames.get(tool.part.name) ?? tool.part.name,
      delta,
    };
  }
  finishTool(index: number, raw?: string): LlmStreamEvent | undefined {
    const tool = this.tools.get(index);
    if (!tool || tool.done) return;
    tool.done = true;
    tool.part.name = this.originalNames.get(tool.part.name) ?? tool.part.name;
    let error: string | undefined;
    try {
      const args: unknown = JSON.parse(raw ?? (tool.raw || "{}"));
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("Tool arguments must be an object");
      tool.part.arguments = args as Record<string, unknown>;
    } catch (cause) {
      tool.part.rawArguments = raw ?? tool.raw;
      error = String(cause);
    }
    return {
      type: "tool_call_done",
      index,
      toolCall: tool.part,
      ...(error ? { error } : {}),
    };
  }
  *finish(
    rawRequest?: unknown,
    rawResponse?: unknown,
  ): Generator<LlmStreamEvent> {
    if (!this.stopReason)
      throw new Error("LLM stream truncated: missing terminal event");
    for (const index of this.tools.keys()) {
      const event = this.finishTool(index);
      if (event) yield event;
    }
    if (this.usageObserved) yield { type: "usage", usage: this.usage };
    yield {
      type: "done",
      assistantMessage: { role: "assistant", content: this.content },
      stopReason: this.stopReason,
      ...(this.nativeFinishReason
        ? { nativeFinishReason: this.nativeFinishReason }
        : {}),
      usage: this.usage,
      ...(!this.usageObserved ? { usageObserved: false as const } : {}),
      ...(rawRequest === undefined ? {} : { rawRequest }),
      ...(rawResponse === undefined ? {} : { rawResponse }),
    };
  }
}
