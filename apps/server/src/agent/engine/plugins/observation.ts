import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type pg from "pg";
import type { LlmRequest } from "../../../providers/llm/types.js";
import type { ContentStorage } from "../../persistence/content-storage.js";
import type { EnginePlugin, EngineRunContext } from "../types.js";

function composition(request: LlmRequest) {
  return {
    systemCharacters: request.systemPrompt.length,
    dynamicCharacters: request.dynamicSystemContext?.length ?? 0,
    messageCharacters: JSON.stringify(request.messages).length,
    toolCharacters: JSON.stringify([
      ...(request.tools ?? []),
      ...(request.dynamicTools ?? []),
    ]).length,
  };
}
export function createObservationPlugin(
  options: {
    harnessCaptureFullState?: boolean;
    contentStore?: Pick<ContentStorage, "putObject" | "withSharedLock">;
    associateFullState?: (
      hash: string,
      context: EngineRunContext,
      request: LlmRequest,
    ) => Promise<boolean>;
  } = {},
): EnginePlugin {
  const capture =
    options.harnessCaptureFullState ??
    AGENT_GOVERNANCE_DEFAULTS.harnessCaptureFullState;
  return {
    captureFullState: capture,
    async afterModelRequest(result, request, context) {
      let fullStateSha256: string | undefined;
      if (capture) {
        const { contentStore, associateFullState } = options;
        if (!contentStore || !associateFullState)
          throw new Error("完整状态捕获未装配内容存储或诊断引用。");
        fullStateSha256 = await contentStore.withSharedLock(
          context.instanceId,
          async () => {
            const hash = await contentStore.putObject(
              context.instanceId,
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
            return (await associateFullState(hash, context, request))
              ? hash
              : undefined;
          },
        );
      }
      context.emit({
        type: "observation",
        usage: result.usage,
        composition: composition(request),
        ...(fullStateSha256 ? { fullStateSha256 } : {}),
      });
    },
  };
}
/** 必须在发布对象的共享 GC 锁内关联已存在的诊断请求；迟到请求不能重建记录。 */
export async function associateFullState(
  pool: pg.Pool,
  instanceId: string,
  requestId: string,
  hash: string,
) {
  const result = await pool.query(
    "UPDATE public.context_model_requests SET full_state_sha256=decode($3,'hex') WHERE instance_id=$1 AND id=$2",
    [instanceId, requestId, hash],
  );
  return result.rowCount === 1;
}
