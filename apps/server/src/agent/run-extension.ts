import type { ModelCallPurpose } from "@kenfutwork/shared";
import type {
  PromptCompositionContext,
  RunToolResolutionContext,
  SystemPromptRegistry,
  ToolExecutionContext,
  ToolRegistry,
} from "../kernel/types.js";
import type { LlmClient } from "../providers/llm/types.js";
import type { ModelInvocationSnapshot } from "../providers/types.js";
import type { EnginePlugin, EngineTool } from "./engine/types.js";

export type AgentEventIdentity = { agentCallId?: string; agentName?: string };
/** 模型边界控制；选择由可信输入冻结，解析仍绑定当前Run的Actor/Scope。 */
export interface AgentRunModelControl {
  selectInvocation(invocation: ModelInvocationSnapshot): void;
  resolveCurrent(): Promise<LlmClient>;
}
export interface AgentRunExtensionContext {
  modelControl?: AgentRunModelControl;
  prompt?:
    | { registry: SystemPromptRegistry; composition: PromptCompositionContext }
    | undefined;
  registry: ToolRegistry;
  resolution: RunToolResolutionContext;
  execution: ToolExecutionContext;
}

/** 第一方引擎插件接口。 */
export interface AgentEngineExtension {
  plugin: EnginePlugin;
  tools?: readonly EngineTool[];
}
export interface AgentRunExtension {
  preset: "code" | "design" | "shared";
  canonicalToolEvents?: boolean;
  createEngineExtension?(
    identity: AgentEventIdentity,
    context: AgentRunExtensionContext,
    options: {
      resolveInvocation: (
        invocation: ModelInvocationSnapshot,
      ) => Promise<LlmClient>;
      purpose?: ModelCallPurpose;
    },
  ): AgentEngineExtension | undefined;
}
