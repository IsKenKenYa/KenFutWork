import type { ProviderProtocol } from "@kenfutwork/shared";
import { normalizeProviderBaseUrl } from "../base-url.js";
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
  normalized = false,
}: {
  protocol: ProviderProtocol;
  model: string;
  credentials: InstanceCredentials;
  extraBody?: Record<string, unknown>;
  onResponsesFallback?: () => void;
  normalized?: boolean;
}): LlmClient {
  if (!credentials.apiKey.trim()) throw new Error("Missing apiKey");
  validateInstanceModelExtraBody(extraBody);
  const normalizedBaseUrl = normalized
    ? credentials.baseUrl
    : normalizeProviderBaseUrl(protocol, credentials.baseUrl);
  const effectiveCredentials: InstanceCredentials =
    normalizedBaseUrl && normalizedBaseUrl !== credentials.baseUrl
      ? { ...credentials, baseUrl: normalizedBaseUrl }
      : credentials;
  switch (protocol) {
    case "openai-compatible":
      return (effectiveCredentials.useResponsesApi ??
        effectiveCredentials.responsesApi)
        ? createOpenAiResponsesClient(
            model,
            effectiveCredentials,
            extraBody,
            onResponsesFallback,
          )
        : createOpenAiChatClient(model, effectiveCredentials, extraBody);
    case "anthropic":
      return createAnthropicClient(model, effectiveCredentials, extraBody);
    case "gemini":
      return createGeminiClient(model, effectiveCredentials, extraBody);
    default:
      throw new Error(`Unsupported LLM protocol: ${protocol}`);
  }
}
