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

export function engineArchiveUri(reference: AgentContextHistoryReference) {
  return `kfw-context-history:/${Buffer.from(JSON.stringify(reference)).toString("base64url")}.md`;
}
export function decodeEngineArchiveUri(uri: string) {
  const match = /^kfw-context-history:\/([A-Za-z0-9_-]+)\.md$/u.exec(uri);
  if (!match?.[1]) throw new Error("历史归档引用无效。");
  const ref = z
    .object({ adapter: z.string(), key: z.string() })
    .parse(JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")));
  return decodeEngineReference(ref);
}
