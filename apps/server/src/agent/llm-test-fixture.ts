import type {
  LlmClient,
  LlmCompletionResult,
  LlmMessage,
  LlmRequest,
  LlmStreamEvent,
} from "../providers/llm/types.js";

export function isUserMessage(
  message: LlmMessage,
): message is Extract<LlmMessage, { role: "user" }> {
  return message.role === "user";
}
export function isAssistantMessage(
  message: LlmMessage,
): message is Extract<LlmMessage, { role: "assistant" }> {
  return message.role === "assistant";
}
export function isToolResultMessage(
  message: LlmMessage,
): message is Extract<LlmMessage, { role: "toolResult" }> {
  return message.role === "toolResult";
}
export function assistantText(
  message: Extract<LlmMessage, { role: "assistant" }>,
) {
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}
export function assistantToolCalls(
  message: Extract<LlmMessage, { role: "assistant" }>,
) {
  return message.content.filter((part) => part.type === "toolCall");
}

/** 第一方模型测试夹具：测试提供完整响应，流按真实接口传递正文和用量。 */
export function fixtureLlm(
  complete: (
    request: LlmRequest,
  ) => LlmCompletionResult | Promise<LlmCompletionResult>,
): LlmClient {
  return {
    protocol: "openai-compatible",
    model: "fixture",
    async complete(request) {
      return complete(request);
    },
    async *stream(request): AsyncIterable<LlmStreamEvent> {
      const result = await complete(request);
      for (const part of result.assistantMessage.content) {
        if (part.type === "text" && part.text)
          yield { type: "text_delta", delta: part.text };
      }
      if (result.usageObserved !== false)
        yield { type: "usage", usage: result.usage };
      yield { type: "done", ...result };
    },
  };
}

export function fixtureTextLlm(text = "完成"): LlmClient {
  return fixtureLlm(() => ({
    assistantMessage: { role: "assistant", content: [{ type: "text", text }] },
    stopReason: "stop",
    usage: { inputTokens: 1, outputTokens: 1 },
  }));
}
