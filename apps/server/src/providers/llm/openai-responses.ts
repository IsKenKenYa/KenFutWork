import type OpenAI from "openai";
import { mergeInvocationParameters } from "../request-options.js";
import type { InstanceCredentials } from "../types.js";
import {
  bodyFor,
  cacheOptions,
  client,
  Output,
  parts,
  textContent,
} from "./common.js";
import { createOpenAiChatClient } from "./openai-chat.js";
import type { LlmContentPart, LlmRequest } from "./types.js";

let openAiSdkPromise: Promise<typeof import("openai")> | null = null;
function loadOpenAiSdk() {
  openAiSdkPromise ??= import("openai");
  return openAiSdkPromise;
}

function inputPart(
  part: LlmContentPart,
):
  | OpenAI.Responses.ResponseInputText
  | OpenAI.Responses.ResponseInputImage
  | OpenAI.Responses.ResponseInputFile {
  if (part.type === "text") return { type: "input_text", text: part.text };
  if (part.type === "image")
    return {
      type: "input_image",
      detail: "auto",
      image_url:
        "url" in part ? part.url : `data:${part.mimeType};base64,${part.data}`,
    };
  if (part.type === "document")
    return {
      type: "input_file",
      filename: "document.pdf",
      file_data: `data:${part.mimeType};base64,${part.data}`,
    };
  throw new Error(`Unsupported input content: ${part.type}`);
}

function input(request: LlmRequest): OpenAI.Responses.ResponseInput {
  const result: OpenAI.Responses.ResponseInput = [];
  if (request.dynamicSystemContext)
    result.push({ role: "developer", content: request.dynamicSystemContext });
  for (const message of request.messages) {
    if (message.role === "toolResult") {
      result.push({
        type: "function_call_output",
        call_id: message.toolCallId,
        output: parts(message.content).every((part) => part.type === "text")
          ? textContent(message.content)
          : parts(message.content).map(inputPart),
      });
    } else if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "text")
          result.push({ role: "assistant", content: part.text });
        if (part.type === "toolCall")
          result.push({
            type: "function_call",
            call_id: part.id,
            name: part.name,
            arguments: part.rawArguments ?? JSON.stringify(part.arguments),
          });
      }
    } else {
      result.push({
        role: "user",
        content: parts(message.content).map(inputPart),
      });
    }
  }
  return result;
}
export function createOpenAiResponsesClient(
  model: string,
  credentials: InstanceCredentials,
  extraBody?: Record<string, unknown>,
  onResponsesFallback?: () => void,
) {
  let cachedSdk: {
    ctor: typeof import("openai").default;
    sdk: OpenAI;
  } | null = null;
  const ensureSdk = async () => {
    if (cachedSdk) return cachedSdk;
    const ctor = (await loadOpenAiSdk()).default;
    cachedSdk = {
      ctor,
      sdk: new ctor({
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseURL: credentials.baseUrl } : {}),
        defaultHeaders: credentials.headers ?? {},
        maxRetries: credentials.invocationMaxRetries ?? 0,
      }),
    };
    return cachedSdk;
  };
  const fallback =
    credentials.useResponsesApi === undefined &&
    credentials.responsesApi === true
      ? createOpenAiChatClient(model, credentials, extraBody)
      : undefined;
  let responsesActive = true;
  return client(
    "openai-compatible",
    model,
    async function* (request: LlmRequest) {
      if (!responsesActive && fallback) {
        yield* fallback.stream(request);
        return;
      }
      const { ctor: OpenAICtor, sdk } = await ensureSdk();
      const options = bodyFor(request, extraBody);
      const streaming = request.streaming ?? true;
      const body = mergeInvocationParameters(
        {
          model,
          store: false,
          instructions: request.systemPrompt,
          input: input(request),
          ...(request.tools?.length || request.dynamicTools?.length
            ? {
                tools: [
                  ...(request.tools ?? []),
                  ...(request.dynamicTools ?? []),
                ].map((tool) => ({
                  type: "function",
                  ...tool,
                  strict: false,
                })),
              }
            : {}),
          ...cacheOptions(request),
          ...(request.cacheRetention === "long"
            ? { prompt_cache_retention: "24h" }
            : {}),
        },
        options,
      ) as OpenAI.Responses.ResponseCreateParams;
      const transport = request.signal ? { signal: request.signal } : {};
      const output = new Output();
      const rawEvents: unknown[] | undefined =
        request.captureFullState && streaming ? [] : undefined;
      let rawResponse: unknown;
      function completed(
        response: OpenAI.Responses.Response,
        status = response.status,
      ) {
        if (status === "failed")
          throw new Error(response.error?.message ?? "LLM response failed");
        const usage = response.usage;
        if (usage)
          output.usage = {
            inputTokens: usage.input_tokens,
            outputTokens: usage.output_tokens,
            ...(usage.input_tokens_details?.cached_tokens !== undefined
              ? { cachedInputTokens: usage.input_tokens_details.cached_tokens }
              : {}),
            ...(usage.output_tokens_details?.reasoning_tokens !== undefined
              ? {
                  reasoningTokens: usage.output_tokens_details.reasoning_tokens,
                }
              : {}),
          };
        if (status === "cancelled") output.stopReason = "aborted";
        else if (status === "incomplete")
          output.stopReason =
            response.incomplete_details?.reason === "content_filter"
              ? "content_filter"
              : "length";
        else if (status === "completed" || status === undefined)
          output.stopReason = response.output.some(
            (item) => item.type === "function_call",
          )
            ? "tool_calls"
            : "stop";
      }
      let emitted = false;
      try {
        if (streaming) {
          for await (const event of await sdk.responses.create(
            { ...body, stream: true },
            transport,
          )) {
            rawEvents?.push(event);
            emitted = true;
            switch (event.type) {
              case "response.output_text.delta":
                yield output.text("text", event.delta);
                break;
              case "response.reasoning_summary_text.delta":
              case "response.reasoning_text.delta":
                yield output.text("thinking", event.delta);
                break;
              case "response.output_item.added":
                if (event.item.type === "function_call")
                  yield output.tool(
                    event.output_index,
                    event.item.call_id,
                    event.item.name,
                    event.item.arguments,
                  );
                break;
              case "response.function_call_arguments.delta":
                yield output.tool(event.output_index, "", "", event.delta);
                break;
              case "response.output_item.done":
                if (event.item.type === "function_call") {
                  const done = output.finishTool(
                    event.output_index,
                    event.item.arguments,
                  );
                  if (done) yield done;
                }
                break;
              case "response.completed":
                completed(event.response, "completed");
                break;
              case "response.incomplete":
                completed(event.response, "incomplete");
                break;
              case "response.failed":
                completed(event.response, "failed");
                break;
              case "error":
                throw new Error(event.message);
            }
          }
        } else {
          const response = await sdk.responses.create(
            { ...body, stream: false },
            transport,
          );
          if (request.captureFullState) rawResponse = response;
          for (const [index, item] of response.output.entries()) {
            if (item.type === "message")
              for (const part of item.content) {
                if (part.type === "output_text")
                  yield output.text("text", part.text);
              }
            if (item.type === "reasoning")
              for (const part of item.content ?? item.summary)
                yield output.text("thinking", part.text);
            if (item.type === "function_call")
              yield output.tool(index, item.call_id, item.name, item.arguments);
          }
          completed(response);
        }
      } catch (error) {
        // 原生请求固定为 POST /responses，仅在尚未输出且端点返回 404/405 时回退。
        if (
          !fallback ||
          emitted ||
          request.signal?.aborted ||
          !(error instanceof OpenAICtor.APIError) ||
          (error.status !== 404 && error.status !== 405)
        )
          throw error;
        if (responsesActive) {
          responsesActive = false;
          onResponsesFallback?.();
        }
        yield* fallback.stream(request);
        return;
      }
      request.signal?.throwIfAborted();
      yield* output.finish(
        request.captureFullState ? { ...body, stream: streaming } : undefined,
        rawEvents ?? rawResponse,
      );
    },
  );
}
