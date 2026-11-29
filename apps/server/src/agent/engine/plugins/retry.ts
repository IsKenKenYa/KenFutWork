import { setTimeout } from "node:timers/promises";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import { classifyProviderRateLimit } from "../../../utils/provider-rate-limit.js";
import type { EnginePlugin } from "../types.js";

function retryable(error: unknown): boolean {
  const visited = new Set<unknown>();
  let result = false;
  while (error && !visited.has(error)) {
    visited.add(error);
    const value = error as {
      retryable?: boolean;
      cause?: unknown;
      status?: number;
      statusCode?: number;
    };
    if (
      value.retryable === false ||
      classifyProviderRateLimit(value) === "quota"
    )
      return false;
    const status = value.status ?? value.statusCode;
    if (
      status &&
      status >= 400 &&
      status < 500 &&
      status !== 429 &&
      status !== 408
    )
      return false;
    result ||=
      value.retryable === true ||
      status === 429 ||
      status === 408 ||
      (status !== undefined && status >= 500) ||
      /429|rate.?limit|\b5\d\d\b|timeout|timed out|econn|enotfound|eai_again|socket|fetch failed|network|overloaded/iu.test(
        String(error),
      );
    error = value.cause;
  }
  return result;
}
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
      for (let attempt = 1; ; attempt++) {
        context.signal?.throwIfAborted();
        try {
          return await invoke();
        } catch (error) {
          context.signal?.throwIfAborted();
          if ((!infinite && attempt >= max) || !retryable(error)) throw error;
          await delay(
            Math.min(30_000, 1000 * 2 ** (attempt - 1)),
            context.signal,
          );
          context.signal?.throwIfAborted();
          context.emit({ type: "model_retry", attempt: attempt + 1 });
        }
      }
    },
  };
}
