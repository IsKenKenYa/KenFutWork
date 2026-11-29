import type { LlmRequest } from "../../../providers/llm/types.js";
import type { EnginePlugin } from "../types.js";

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
export function createObservationPlugin(): EnginePlugin {
  return {
    afterModelRequest(result, request, context) {
      context.emit({
        type: "observation",
        usage: result.usage,
        composition: composition(request),
      });
    },
  };
}
