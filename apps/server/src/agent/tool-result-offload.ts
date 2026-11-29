import { ToolMessage } from "@langchain/core/messages";
import type { AgentMiddleware } from "langchain";
import {
  buildToolResultOffloadNotice,
  type ToolResultOffloadMiddlewareOptions,
} from "./tool-result-offload-writer.js";

export * from "./tool-result-offload-writer.js";

type UnknownMessage = Record<string, unknown>;

function isToolMessage(message: UnknownMessage): boolean {
  return (
    ToolMessage.isInstance(message) ||
    (typeof message.getType === "function" && message.getType() === "tool")
  );
}

function rebuildWithText(
  message: UnknownMessage,
  text: string,
): UnknownMessage {
  const rebuilt = new ToolMessage({
    content: text,
    tool_call_id: String(message.tool_call_id ?? ""),
    ...(typeof message.name === "string" ? { name: message.name } : {}),
    ...(message.additional_kwargs
      ? { additional_kwargs: message.additional_kwargs as never }
      : {}),
    ...(message.response_metadata
      ? { response_metadata: message.response_metadata as never }
      : {}),
    ...(typeof message.id === "string" ? { id: message.id } : {}),
    ...(message.status === "success" || message.status === "error"
      ? { status: message.status }
      : {}),
  });
  // artifact 是展示用的结构化副本，外置只作用于模型可见文本。
  if (message.artifact !== undefined) rebuilt.artifact = message.artifact;
  return rebuilt as unknown as UnknownMessage;
}

export function createToolResultOffloadMiddleware(
  options: ToolResultOffloadMiddlewareOptions,
): AgentMiddleware {
  const offloaded = new Map<string, string>();
  // 缓存外置说明，每次模型请求都替换原始消息，已外置的调用不重复写盘。
  return {
    name: "kenfutworkToolResultOffload",
    async wrapModelCall(
      request: unknown,
      handler: (req: unknown) => Promise<unknown>,
    ) {
      const messages = (request as { messages?: UnknownMessage[] }).messages;
      if (!Array.isArray(messages) || messages.length === 0)
        return handler(request);

      const next = [...messages];
      for (let index = 0; index < messages.length; index += 1) {
        const message = messages[index];
        if (!message || !isToolMessage(message)) continue;
        const content = message.content;
        if (typeof content !== "string") continue;
        if (content.length <= options.maxChars) continue;
        const toolCallId = String(message.tool_call_id ?? "");
        if (toolCallId.length === 0) continue;
        let notice = offloaded.get(toolCallId);
        if (notice === undefined) {
          const target = await options.writer.write(toolCallId, content);
          notice = buildToolResultOffloadNotice(target);
          offloaded.set(toolCallId, notice);
        }
        next[index] = rebuildWithText(message, notice);
      }
      return handler({ ...(request as object), messages: next });
    },
  } as unknown as AgentMiddleware;
}
