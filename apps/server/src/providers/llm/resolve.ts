import type { ProviderProtocol } from "@kenfutwork/shared";
import { validateInstanceModelExtraBody } from "../request-options.js";
import type { InstanceCredentials } from "../types.js";
import { createAnthropicClient } from "./anthropic.js";
import { createGeminiClient } from "./gemini.js";
import { createOpenAiChatClient } from "./openai-chat.js";
import { createOpenAiResponsesClient } from "./openai-responses.js";
import type { LlmClient } from "./types.js";

export function createFirstPartyLlmClient({
  protocol,
  model,
  credentials,
  extraBody,
  onResponsesFallback,
}: {
  protocol: ProviderProtocol;
  model: string;
  credentials: InstanceCredentials;
  extraBody?: Record<string, unknown>;
  onResponsesFallback?: () => void;
}): LlmClient {
  if (!credentials.apiKey.trim()) throw new Error("Missing apiKey");
  validateInstanceModelExtraBody(extraBody);
  switch (protocol) {
    case "openai-compatible":
      return (credentials.useResponsesApi ?? credentials.responsesApi)
        ? createOpenAiResponsesClient(
            model,
            credentials,
            extraBody,
            onResponsesFallback,
          )
        : createOpenAiChatClient(model, credentials, extraBody);
    case "anthropic":
      return createAnthropicClient(model, credentials, extraBody);
    case "gemini":
      return createGeminiClient(model, credentials, extraBody);
    default:
      throw new Error(`Unsupported LLM protocol: ${protocol}`);
  }
}
