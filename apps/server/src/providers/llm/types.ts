import type { ProviderProtocol } from "@kenfutwork/shared";
import type { AgentContextResourceBinding } from "../../agent/context-history.js";

export type LlmToolCall = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
  signature?: string;
  protocol?: LlmProtocol;
};
export type LlmProtocol = ProviderProtocol;
export type LlmContentPart =
  | { type: "text"; text: string }
  | {
      type: "thinking";
      text: string;
      signature?: string;
      redacted?: boolean;
      protocol?: LlmProtocol;
    }
  | ({ type: "image"; mimeType: string } & ({ data: string } | { url: string }))
  | { type: "document"; mimeType: "application/pdf"; data: string }
  | LlmToolCall;
export type LlmAssistantMessage = {
  role: "assistant";
  usage?: LlmUsage;
  content: LlmContentPart[];
};
export type LlmMessage =
  | {
      role: "user";
      content: string | LlmContentPart[];
      id?: string;
      summary?: true;
      /** Persisted host-owned aliases appended to a compacted summary, not provider metadata. */
      summaryResourceBindings?: readonly AgentContextResourceBinding[];
    }
  | LlmAssistantMessage
  | {
      role: "toolResult";
      toolCallId: string;
      name: string;
      content: string | LlmContentPart[];
      isError?: boolean;
    };
export interface LlmToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}
export interface LlmRequest {
  systemPrompt: string;
  dynamicSystemContext?: string;
  messages: readonly LlmMessage[];
  tools?: readonly LlmToolDefinition[];
  dynamicTools?: readonly LlmToolDefinition[];
  extraBody?: Record<string, unknown>;
  cacheKey?: string;
  cacheRetention?: "none" | "short" | "long";
  signal?: AbortSignal;
  streaming?: boolean;
  /** 仅诊断显式开启时保留供应商请求正文和响应正文，不包含认证头。 */
  captureFullState?: boolean;
}
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
}
export type LlmStopReason =
  | "stop"
  | "tool_calls"
  | "length"
  | "content_filter"
  | "error"
  | "aborted";
export interface LlmCompletionResult {
  assistantMessage: LlmAssistantMessage;
  stopReason: LlmStopReason;
  /** 原生终止原因，仅供内部独立请求判断结果完整性。 */
  nativeFinishReason?: string;
  usage: LlmUsage;
  /** False when the provider did not report usage. */
  usageObserved?: false;
  rawRequest?: unknown;
  rawResponse?: unknown;
}
export type LlmStreamEvent =
  | { type: "text_delta" | "thinking_delta"; delta: string }
  | {
      type: "tool_call_delta";
      index: number;
      id: string;
      name: string;
      delta: string;
    }
  | {
      type: "tool_call_done";
      index: number;
      toolCall: LlmToolCall;
      error?: string;
    }
  | { type: "usage"; usage: LlmUsage }
  | ({ type: "done" } & LlmCompletionResult);
export interface LlmClient {
  protocol: ProviderProtocol;
  model: string;
  stream(request: LlmRequest): AsyncIterable<LlmStreamEvent>;
  complete(request: LlmRequest): Promise<LlmCompletionResult>;
}
