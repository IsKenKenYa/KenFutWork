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
> & { offloaded?: true; exitCode?: number };
export interface EngineTool extends LlmToolDefinition {
  execute(
    args: Record<string, unknown>,
    context: EngineRunContext,
    call: LlmToolCall,
  ): Promise<EngineToolResult>;
}
export interface EngineRunContext {
  threadId: string;
  /** 独立模型请求宿主提供的请求标识。 */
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
export interface ModelCallTiming {
  /** 本次模型调用的生成耗时（毫秒；流式优先取首输出到结束的解码耗时）。 */
  durationMs: number;
}
export interface EnginePlugin {
  captureFullState?: boolean;
  onUserMessage?(context: EngineRunContext): void;
  hasPendingModelInput?(context: EngineRunContext): Promise<boolean> | boolean;
  beforeModelRequest?(
    request: LlmRequest,
    context: EngineRunContext,
  ): Promise<void> | void;
  /** 工具执行前检查当前可用性，仍使用正常的工具错误处理路径。 */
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
    timing?: ModelCallTiming,
  ): void;
  afterModelRequest?(
    result: LlmCompletionResult,
    request: LlmRequest,
    context: EngineRunContext,
  ): Promise<void> | void;
  /** 上游模型返回上下文长度溢出错误时触发恢复（如强制修剪/压缩）；返回 true 表示已更新 request.messages 可重试一次。 */
  onContextOverflow?(
    request: LlmRequest,
    context: EngineRunContext,
  ): Promise<boolean> | boolean;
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
    };
export type EngineTurnResult = {
  messages: readonly EngineMessage[];
  reason:
    | "stop"
    | "length"
    | "aborted"
    | "max_turns"
    | "oscillation"
    | "content_filter"
    | "error";
  detail?: string;
};
