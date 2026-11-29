// Test-only bridge for old scripted chat-model doubles, not a production provider.
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import {
  AIMessage,
  type BaseMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmContentPart,
  LlmMessage,
  LlmRequest,
  LlmStreamEvent,
  LlmUsage,
} from "../providers/llm/types.js";

export function fixtureNativeMessage(message: LlmMessage): BaseMessage {
  if (message.role === "user")
    return new HumanMessage({
      content:
        typeof message.content === "string"
          ? message.content
          : message.content.map((part) =>
              part.type === "image"
                ? {
                    type: "image_url",
                    image_url:
                      "data" in part
                        ? `data:${part.mimeType};base64,${part.data}`
                        : part.url,
                  }
                : part.type === "document"
                  ? {
                      type: "document",
                      mimeType: part.mimeType,
                      data: part.data,
                    }
                  : part,
            ),
      ...(message.id ? { id: message.id } : {}),
      ...(message.summary
        ? { additional_kwargs: { lc_source: "summarization" } }
        : {}),
    });
  if (message.role === "toolResult")
    return new ToolMessage({
      tool_call_id: message.toolCallId,
      name: message.name,
      content:
        typeof message.content === "string"
          ? message.content
          : message.content.map((part) =>
              part.type === "text"
                ? part
                : { type: "text", text: JSON.stringify(part) },
            ),
      ...(message.isError ? { status: "error" as const } : {}),
    });
  const parts = message.content.filter(
    (part) => part.type === "text" || part.type === "thinking",
  );
  const native = new AIMessage({
    content: parts.map((part) => part.text).join(""),
    tool_calls: message.content.flatMap((part) =>
      part.type === "toolCall"
        ? [{ id: part.id, name: part.name, args: part.arguments }]
        : [],
    ),
  });
  if (message.usage)
    Object.assign(native, {
      usage_metadata: {
        input_tokens: message.usage.inputTokens,
        output_tokens: message.usage.outputTokens,
        total_tokens: message.usage.inputTokens + message.usage.outputTokens,
        ...(message.usage.cachedInputTokens === undefined
          ? {}
          : {
              input_token_details: {
                cache_read: message.usage.cachedInputTokens,
              },
            }),
      },
    });
  return native;
}

export function fixtureLlm(model: BaseLanguageModel): LlmClient {
  async function call(
    request: LlmRequest,
  ): Promise<{ result: LlmCompletionResult; usage?: LlmUsage }> {
    const answer = await model.invoke(
      [
        new SystemMessage(request.systemPrompt),
        ...request.messages.map(fixtureNativeMessage),
      ],
      request.signal ? { signal: request.signal } : {},
    );
    if (!AIMessage.isInstance(answer))
      throw new Error("fixture did not return assistant message");
    const content: LlmContentPart[] =
      typeof answer.content === "string"
        ? [{ type: "text", text: answer.content }]
        : answer.content.flatMap((part) =>
            typeof part === "string"
              ? [{ type: "text" as const, text: part }]
              : part.type === "text" && typeof part.text === "string"
                ? [{ type: "text" as const, text: part.text }]
                : [],
          );
    for (const tool of answer.tool_calls ?? [])
      content.push({
        type: "toolCall",
        id: tool.id ?? "fixture-call",
        name: tool.name,
        arguments: tool.args,
      });
    const metadata = (
      answer as unknown as {
        usage_metadata?: {
          input_tokens: number;
          output_tokens: number;
          input_token_details?: { cache_read?: number };
        };
      }
    ).usage_metadata;
    const usage = metadata
      ? {
          inputTokens: metadata.input_tokens,
          outputTokens: metadata.output_tokens,
          ...(metadata.input_token_details?.cache_read === undefined
            ? {}
            : { cachedInputTokens: metadata.input_token_details.cache_read }),
        }
      : undefined;
    const finish = answer.response_metadata?.finish_reason;
    const result: LlmCompletionResult = {
      assistantMessage: { role: "assistant", content },
      usage: usage ?? { inputTokens: 0, outputTokens: 0 },
      ...(!usage ? { usageObserved: false as const } : {}),
      ...(typeof finish === "string" && finish
        ? { nativeFinishReason: finish }
        : {}),
      stopReason:
        finish === "length" || finish === "max_tokens"
          ? "length"
          : content.some((part) => part.type === "toolCall")
            ? "tool_calls"
            : "stop",
    };
    return { result, ...(usage ? { usage } : {}) };
  }
  return {
    protocol: "openai-compatible",
    model: "fixture",
    async complete(request) {
      return (await call(request)).result;
    },
    async *stream(request): AsyncGenerator<LlmStreamEvent> {
      const { result, usage } = await call(request);
      for (const part of result.assistantMessage.content)
        if (part.type === "text" && part.text)
          yield { type: "text_delta", delta: part.text };
      if (usage) yield { type: "usage", usage };
      yield { type: "done", ...result };
    },
  };
}

export function fixtureTextLlm(text = "完成"): LlmClient {
  const result: LlmCompletionResult = {
    assistantMessage: { role: "assistant", content: [{ type: "text", text }] },
    stopReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1 },
  };
  return {
    protocol: "openai-compatible",
    model: "fixture",
    async complete() {
      return structuredClone(result);
    },
    async *stream() {
      yield { type: "text_delta", delta: text };
      yield { type: "usage", usage: result.usage };
      yield { type: "done", ...structuredClone(result) };
    },
  };
}
