import { randomUUID } from "node:crypto";
import type {
  Content,
  GenerateContentResponse,
  GoogleGenAI,
  Part,
} from "@google/genai";
import { modelToolName } from "../../utils/tool-name.js";
import type { InstanceCredentials } from "../types.js";
import {
  bodyFor,
  client,
  isTokenCount,
  Output,
  parts,
  textContent,
} from "./common.js";
import type { LlmContentPart, LlmMessage, LlmRequest } from "./types.js";

let googleGenAiPromise: Promise<typeof import("@google/genai")> | null = null;
function loadGoogleGenAi() {
  googleGenAiPromise ??= import("@google/genai");
  return googleGenAiPromise;
}

function part(value: LlmContentPart): Part | undefined {
  switch (value.type) {
    case "text":
      return { text: value.text };
    case "thinking":
      if (value.redacted || value.protocol !== "gemini") return undefined;
      return {
        text: value.text,
        thought: true,
        ...(value.signature ? { thoughtSignature: value.signature } : {}),
      };
    case "image":
      return "url" in value
        ? { fileData: { fileUri: value.url, mimeType: value.mimeType } }
        : { inlineData: { data: value.data, mimeType: value.mimeType } };
    case "document":
      return { inlineData: { data: value.data, mimeType: value.mimeType } };
    case "toolCall":
      return {
        functionCall: {
          id: value.id,
          name: modelToolName(value.name),
          args: value.arguments,
        },
        ...(value.signature && value.protocol === "gemini"
          ? { thoughtSignature: value.signature }
          : {}),
      };
  }
}
function message(value: LlmMessage): Content {
  if (value.role === "toolResult")
    return {
      role: "user",
      parts: [
        {
          functionResponse: {
            id: value.toolCallId,
            name: modelToolName(value.name),
            response: value.isError
              ? { error: textContent(value.content) }
              : { output: textContent(value.content) },
          },
        },
        ...parts(value.content)
          .filter((item) => item.type === "image" || item.type === "document")
          .map(part)
          .filter((item): item is Part => item !== undefined),
      ],
    };
  const mapped = parts(value.content)
    .map(part)
    .filter((item): item is Part => item !== undefined);
  return {
    role: value.role === "assistant" ? "model" : "user",
    parts: mapped.length ? mapped : [{ text: " " }],
  };
}
export function createGeminiClient(
  model: string,
  credentials: InstanceCredentials,
  extraBody?: Record<string, unknown>,
) {
  let cachedSdk: GoogleGenAI | null = null;
  const ensureSdk = async () => {
    if (cachedSdk) return cachedSdk;
    const { GoogleGenAI: GoogleGenAICtor } = await loadGoogleGenAi();
    cachedSdk = new GoogleGenAICtor({
      apiKey: credentials.apiKey,
      httpOptions: {
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(credentials.headers ? { headers: credentials.headers } : {}),
        retryOptions: { attempts: (credentials.invocationMaxRetries ?? 0) + 1 },
      },
    });
    return cachedSdk;
  };
  return client("gemini", model, async function* (request: LlmRequest) {
    const sdk = await ensureSdk();
    const options = bodyFor(request, extraBody);
    const contents: Content[] = [];
    let previousWasToolResult = false;
    for (const value of request.messages) {
      const current = message(value);
      if (previousWasToolResult && value.role === "toolResult")
        contents.at(-1)?.parts?.push(...(current.parts ?? []));
      else contents.push(current);
      previousWasToolResult = value.role === "toolResult";
    }
    if (request.dynamicSystemContext) {
      const last = contents.at(-1);
      const dynamic = { text: request.dynamicSystemContext };
      if (last?.role === "user") last.parts?.push(dynamic);
      else contents.push({ role: "user", parts: [dynamic] });
    }
    const output = new Output("gemini");
    const parameters = {
      model,
      contents,
      config: {
        systemInstruction: request.systemPrompt,
        ...(request.tools?.length || request.dynamicTools?.length
          ? {
              tools: [
                {
                  functionDeclarations: output
                    .toolDefinitions(request)
                    .map((tool) => ({
                      name: tool.name,
                      description: tool.description,
                      parametersJsonSchema: tool.parameters,
                    })),
                },
              ],
            }
          : {}),
        ...(request.signal ? { abortSignal: request.signal } : {}),
        httpOptions: { extraBody: options },
      },
    };
    const rawEvents: unknown[] | undefined = request.captureFullState
      ? []
      : undefined;
    let rawResponse: unknown;
    function responseBody(response: GenerateContentResponse) {
      const { sdkHttpResponse: _, ...body } = response;
      return body;
    }
    let index = 0;
    function* consume(response: GenerateContentResponse) {
      const candidate = response.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.text)
          yield output.text(part.thought ? "thinking" : "text", part.text);
        if (part.functionCall) {
          const call = part.functionCall;
          yield output.tool(
            index,
            call.id ?? `call_${randomUUID()}`,
            call.name,
            JSON.stringify(call.args ?? {}),
          );
          if (part.thoughtSignature) output.signature(part.thoughtSignature);
          const done = output.finishTool(index++);
          if (done) yield done;
        } else if (part.thought && part.thoughtSignature) {
          output.signature(part.thoughtSignature);
        }
      }
      const reason = candidate?.finishReason;
      if (reason && reason !== "FINISH_REASON_UNSPECIFIED")
        output.nativeFinishReason = reason;
      if (
        !candidate &&
        response.promptFeedback?.blockReason &&
        response.promptFeedback.blockReason !== "BLOCKED_REASON_UNSPECIFIED"
      )
        output.stopReason = "content_filter";
      else if (reason === "STOP")
        output.stopReason = index ? "tool_calls" : "stop";
      else if (reason && reason !== "FINISH_REASON_UNSPECIFIED")
        output.stopReason =
          reason === "MAX_TOKENS"
            ? "length"
            : [
                  "SAFETY",
                  "RECITATION",
                  "BLOCKLIST",
                  "PROHIBITED_CONTENT",
                  "SPII",
                ].includes(reason)
              ? "content_filter"
              : "error";
      const usage = response.usageMetadata;
      if (
        usage &&
        isTokenCount(usage.promptTokenCount) &&
        isTokenCount(usage.candidatesTokenCount)
      )
        output.usage = {
          ...output.usage,
          inputTokens: usage.promptTokenCount,
          outputTokens: usage.candidatesTokenCount,
          ...(usage.cachedContentTokenCount !== undefined
            ? { cachedInputTokens: usage.cachedContentTokenCount }
            : {}),
          ...(usage.thoughtsTokenCount !== undefined
            ? { reasoningTokens: usage.thoughtsTokenCount }
            : {}),
        };
    }
    if (request.streaming ?? true) {
      for await (const response of await sdk.models.generateContentStream(
        parameters,
      )) {
        if (rawEvents) rawEvents.push(responseBody(response));
        yield* consume(response);
      }
    } else {
      const response = await sdk.models.generateContent(parameters);
      if (request.captureFullState) rawResponse = responseBody(response);
      yield* consume(response);
    }
    request.signal?.throwIfAborted();
    const { abortSignal: _, ...config } = parameters.config;
    yield* output.finish(
      request.captureFullState ? { ...parameters, config } : undefined,
      (request.streaming ?? true) ? rawEvents : rawResponse,
    );
  });
}
