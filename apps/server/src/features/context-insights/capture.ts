import { randomUUID } from "node:crypto";
import {
  contextRequestHttpStatusSchema,
  contextRequestInputSchema,
  type ModelCallPurpose,
} from "@kenfutwork/shared";
import type {
  EnginePlugin,
  EngineRunContext,
} from "../../agent/engine/types.js";
import type { LlmRequest } from "../../providers/llm/types.js";
import type { ContextRequestOwner, ContextRequestWriter } from "./types.js";

async function writeCapture(write: () => Promise<void>) {
  try {
    await write();
  } catch (error) {
    throw Object.assign(new Error("上下文诊断写入失败。", { cause: error }), {
      retryable: false,
    });
  }
}

export const object = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export function readModelHttpFailureStatus(error: unknown): number | undefined {
  // SDK 可把 HTTP 响应放在 response 内，也可能被适配器包装到 cause。只读取数字状态。
  let current = object(error);
  for (let depth = 0; current && depth < 5; depth++) {
    const response = object(current.response);
    for (const candidate of [
      current.status,
      current.statusCode,
      response?.status,
      response?.statusCode,
    ]) {
      if (typeof candidate !== "number") continue;
      const status = contextRequestHttpStatusSchema.safeParse(candidate);
      if (status.success) return status.data;
    }
    current = object(current.cause);
  }
  return undefined;
}

/** Native request diagnostics contain only the model-visible payload, never credentials. */
export function createContextRequestEnginePlugin(
  writer: ContextRequestWriter,
  owner: ContextRequestOwner,
  purpose: ModelCallPurpose = "agent",
): EnginePlugin {
  let id: string | undefined;
  async function start(engine: EngineRunContext, request: LlmRequest) {
    const requestId = randomUUID();
    id = requestId;
    const input = contextRequestInputSchema.parse(
      JSON.parse(
        JSON.stringify({
          messages: [
            [
              { type: "system", data: { content: request.systemPrompt } },
              ...(request.dynamicSystemContext
                ? [
                    {
                      type: "system",
                      data: { content: request.dynamicSystemContext },
                    },
                  ]
                : []),
              ...request.messages.map((message) => ({
                type:
                  message.role === "assistant"
                    ? "ai"
                    : message.role === "user"
                      ? "human"
                      : "tool",
                data:
                  message.role === "user"
                    ? { content: message.content }
                    : message,
              })),
            ],
          ],
          tools: [...(request.tools ?? []), ...(request.dynamicTools ?? [])],
          model: engine.llm.model,
        }),
      ),
    );
    await writeCapture(() =>
      writer.start({
        id: requestId,
        owner,
        purpose,
        input,
        startedAt: new Date().toISOString(),
      }),
    );
  }
  return {
    async wrapModelRequest(invoke, engine, request) {
      await start(engine, request);
      try {
        return await invoke();
      } catch (error) {
        const failedId = id;
        id = undefined;
        const httpStatus = readModelHttpFailureStatus(error);
        if (failedId)
          await writeCapture(() =>
            writer.finish({
              id: failedId,
              owner,
              endedAt: new Date().toISOString(),
              status: engine.signal?.aborted ? "cancelled" : "failed",
              ...(httpStatus === undefined || engine.signal?.aborted
                ? {}
                : { httpStatus }),
              output: null,
              usage: null,
            }),
          );
        throw error;
      }
    },
    async afterModelRequest(result) {
      const completedId = id;
      id = undefined;
      if (completedId)
        await writeCapture(() =>
          writer.finish({
            id: completedId,
            owner,
            endedAt: new Date().toISOString(),
            status:
              result.stopReason === "aborted"
                ? "cancelled"
                : result.stopReason === "error"
                  ? "failed"
                  : "completed",
            output:
              result.stopReason === "aborted" || result.stopReason === "error"
                ? null
                : [
                    {
                      type: "ai",
                      data: {
                        content: result.assistantMessage.content,
                        finishReason: result.stopReason,
                      },
                    },
                  ],
            usage:
              result.stopReason === "aborted" || result.stopReason === "error"
                ? null
                : {
                    inputTokens: result.usage.inputTokens,
                    outputTokens: result.usage.outputTokens,
                    ...(result.usage.cachedInputTokens === undefined
                      ? {}
                      : { cachedInputTokens: result.usage.cachedInputTokens }),
                  },
          }),
        );
    },
  };
}

export { createContextRequestCallbacks } from "../../agent/legacy-context-insights.js";
