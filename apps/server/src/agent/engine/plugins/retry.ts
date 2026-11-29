import { setTimeout } from "node:timers/promises";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { withLlmRequestRetry } from "../../llm-request-retry.js";
import type { EnginePlugin } from "../types.js";

export function createRetryPlugin(
  options: {
    llmRequestMaxRetries?: number;
    llmInfiniteRetry?: boolean;
    delay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  } = {},
): EnginePlugin {
  const max =
    options.llmRequestMaxRetries ??
    AGENT_GOVERNANCE_DEFAULTS.llmRequestMaxRetries;
  const infinite =
    options.llmInfiniteRetry ?? AGENT_GOVERNANCE_DEFAULTS.llmInfiniteRetry;
  const delay =
    options.delay ?? ((ms, signal) => setTimeout(ms, undefined, { signal }));
  return {
    async wrapModelRequest(invoke, context) {
      let attempt = 1;
      return withLlmRequestRetry(
        () => {
          context.beginModelAttempt?.();
          return invoke();
        },
        {
          maxAttempts: max,
          infinite,
          ...(context.signal ? { signal: context.signal } : {}),
          delayMs: async (ms, signal) => {
            await delay(ms, signal);
            signal?.throwIfAborted();
            context.emit({ type: "model_retry", attempt: ++attempt });
          },
        },
      );
    },
  };
}
