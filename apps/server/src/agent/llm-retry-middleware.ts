import type { AgentMiddleware } from "langchain";
import {
  type LlmRequestRetryOptions,
  withLlmRequestRetry,
} from "./llm-request-retry.js";

export * from "./llm-request-retry.js";

export function createLlmRequestRetryMiddleware(
  options: LlmRequestRetryOptions,
): AgentMiddleware {
  return {
    name: "llmRequestRetry",
    async wrapModelCall(
      request: unknown,
      handler: (req: unknown) => Promise<unknown>,
    ) {
      const source = request as {
        runtime?: { signal?: AbortSignal };
        config?: { signal?: AbortSignal };
      };
      // SDK 的模型中间件用 runtime.signal；兼容显式调用传入的信号。
      const signals = [
        source.runtime?.signal,
        source.config?.signal,
        options.signal,
      ].filter((candidate) => candidate !== undefined);
      const signal = signals.length > 1 ? AbortSignal.any(signals) : signals[0];
      return withLlmRequestRetry(() => handler(request), {
        ...options,
        ...(signal ? { signal } : {}),
      });
    },
  } as unknown as AgentMiddleware;
}
