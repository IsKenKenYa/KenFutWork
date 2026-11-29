import type { ModelCallPurpose } from "@kenfutwork/shared";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmMessage,
  LlmRequest,
  LlmStreamEvent,
  LlmToolCall,
  LlmToolDefinition,
  LlmUsage,
} from "../../providers/llm/types.js";
import type {
  AgentEventStore,
  EngineEvent,
  EngineEventInput,
} from "./event-store.js";

export type EngineMessage = LlmMessage;
export type EngineToolResult = Pick<
  Extract<EngineMessage, { role: "toolResult" }>,
  "content" | "isError"
> & { offloaded?: true };
export interface EngineTool extends LlmToolDefinition {
  execute(
    args: Record<string, unknown>,
    context: EngineRunContext,
    call: LlmToolCall,
  ): Promise<EngineToolResult>;
}
export interface EngineRunContext {
  threadId: string;
  /** Request identity supplied by the independent model request host. */
  modelCallId?: string;
  beginModelAttempt?(): void;
  instanceId: string;
  eventStore: AgentEventStore;
  llm: LlmClient;
  selectLlm?(llm: LlmClient): void;
  signal?: AbortSignal;
  messages: readonly EngineMessage[];
  append(event: EngineEventInput): Promise<void>;
  beforeCompaction(): Promise<void>;
  complete(
    request: LlmRequest,
    purpose?: ModelCallPurpose,
  ): Promise<LlmCompletionResult>;
  emit(event: EngineStreamEvent): void;
}
export interface EnginePlugin {
  captureFullState?: boolean;
  hasPendingModelInput?(context: EngineRunContext): Promise<boolean> | boolean;
  beforeModelRequest?(
    request: LlmRequest,
    context: EngineRunContext,
  ): Promise<void> | void;
  /** Optional current availability decision, before execution but inside the normal tool error path. */
  isToolAvailable?(
    call: LlmToolCall,
    context: EngineRunContext,
  ): Promise<boolean> | boolean;
  onUnavailableTool?(
    call: LlmToolCall,
    result: EngineToolResult,
    context: EngineRunContext,
  ): Promise<void> | void;
  beforeToolCall?(
    call: LlmToolCall,
    context: EngineRunContext,
  ): Promise<void> | void;
  afterToolCall?(
    call: LlmToolCall,
    result: EngineToolResult,
    context: EngineRunContext,
  ): Promise<void> | void;
  beforeCompaction?(context: EngineRunContext): Promise<void> | void;
  onOscillationDetected?(
    notification: { count: number; reason: string },
    context: EngineRunContext,
  ): Promise<void> | void;
  wrapModelRequest?<T>(
    invoke: () => Promise<T>,
    context: EngineRunContext,
    request: LlmRequest,
  ): Promise<T>;
  executeTool?(
    call: LlmToolCall,
    tool: EngineTool | undefined,
    context: EngineRunContext,
  ): Promise<EngineToolResult>;
  projectToolResult?(
    call: LlmToolCall,
    result: EngineToolResult,
    context: EngineRunContext,
  ): Promise<EngineToolResult>;
  onModelUsage?(
    usage: LlmUsage,
    request: LlmRequest,
    context: EngineRunContext,
  ): void;
  afterModelRequest?(
    result: LlmCompletionResult,
    request: LlmRequest,
    context: EngineRunContext,
  ): Promise<void> | void;
}
export type EngineStreamEvent =
  | LlmStreamEvent
  | { type: "event"; event: EngineEvent }
  | { type: "model_retry"; attempt: number }
  | { type: "oscillation"; count: number; reason: string }
  | {
      type: "observation";
      usage: LlmUsage;
      composition: {
        systemCharacters: number;
        dynamicCharacters: number;
        messageCharacters: number;
        toolCharacters: number;
      };
      fullStateSha256?: string;
    };
export type EngineTurnResult = {
  messages: readonly EngineMessage[];
  reason:
    | "stop"
    | "length"
    | "aborted"
    | "oscillation"
    | "content_filter"
    | "error";
  detail?: string;
};
