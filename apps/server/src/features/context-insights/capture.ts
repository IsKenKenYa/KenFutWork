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
import { readCurrentLlmAttempt } from "../../agent/llm-request-retry.js";
import type { ContentStorage } from "../../agent/persistence/content-storage.js";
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

/** 原生请求诊断只含模型可见正文，不包含认证凭据。 */
export function createContextRequestEnginePlugin(
  writer: ContextRequestWriter,
  owner: ContextRequestOwner,
  purpose: ModelCallPurpose = "agent",
  fullState?: () => Promise<ContentStorage | null>,
): EnginePlugin {
  let id: string | undefined;
  async function start(engine: EngineRunContext, request: LlmRequest) {
    const requestId = engine.modelCallId ?? randomUUID();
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
    const attempt = readCurrentLlmAttempt();
    await writeCapture(() =>
      writer.start({
        id: requestId,
        owner,
        purpose,
        ...(attempt ? { attempt } : {}),
        input,
        startedAt: new Date().toISOString(),
      }),
    );
  }
  return {
    async wrapModelRequest(invoke, engine, request) {
      const storage = await fullState?.();
      if (storage) request.captureFullState = true;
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
    async afterModelRequest(result, request) {
      const completedId = id;
      id = undefined;
      if (!completedId) return;
      const finish = (fullStateSha256?: string) =>
        writeCapture(() =>
          writer.finish({
            ...(fullStateSha256 ? { fullStateSha256 } : {}),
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
              result.stopReason === "aborted" ||
              result.stopReason === "error" ||
              result.usageObserved === false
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
      const storage = request.captureFullState ? await fullState?.() : null;
      if (storage) {
        // 先在内容库连接池写入对象（仅持 lockPool 共享锁，不嵌套 persistence 池），
        // 再释放锁后写 context_model_requests，消除 lockPool ↔ persistence 跨池锁顺序倒置；
        // 新写入对象受 harnessOrphanGraceMs 宽限期保护，不会被并发 GC 误删。
        const hash = await storage.putObject(
          owner.instanceId,
          Buffer.from(
            JSON.stringify({
              rawRequest: result.rawRequest ?? null,
              rawResponse: result.rawResponse ?? null,
              contextSnapshot: {
                systemPrompt: request.systemPrompt,
                dynamicSystemContext: request.dynamicSystemContext,
                messages: request.messages,
                tools: [
                  ...(request.tools ?? []),
                  ...(request.dynamicTools ?? []),
                ],
              },
            }),
          ),
        );
        await finish(hash);
      } else await finish();
    },
  };
}
