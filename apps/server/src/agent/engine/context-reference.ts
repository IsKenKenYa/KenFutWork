import { z } from "zod";
import type { AgentContextHistoryReference } from "../context-history.js";
import type { EngineReference } from "./event-store.js";

export const FIRST_PARTY_ENGINE_ID = "kenfutwork-engine";
const referenceSchema = z
  .object({ threadId: z.string().min(1), headEventId: z.uuid() })
  .strict();

export function encodeEngineReference({
  threadId,
  headEventId,
}: EngineReference): AgentContextHistoryReference | null {
  return headEventId === null
    ? null
    : {
        adapter: FIRST_PARTY_ENGINE_ID,
        key: JSON.stringify({ threadId, headEventId }),
      };
}

export function decodeEngineReference(reference: AgentContextHistoryReference) {
  if (reference.adapter !== FIRST_PARTY_ENGINE_ID)
    throw new Error("上下文引用不属于第一方引擎。");
  return referenceSchema.parse(JSON.parse(reference.key));
}
