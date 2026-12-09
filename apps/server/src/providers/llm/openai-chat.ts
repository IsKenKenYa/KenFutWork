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
import type { LlmContentPart, LlmMessage, LlmRequest } from "./types.js";

let openAiSdkPromise: Promise<typeof import("openai")> | null = null;
function loadOpenAiSdk() {
  openAiSdkPromise ??= import("openai");
  return openAiSdkPromise;
}

function userPart(part: LlmContentPart): OpenAI.Chat.ChatCompletionContentPart {
  if (part.type === "text") return { type: "text", text: part.text };
  if (part.type === "image")
    return {
      type: "image_url",
      image_url: {
        url:
          "url" in part
            ? part.url
            : `data:${part.mimeType};base64,${part.data}`,
      },
    };
  if (part.type === "document")
    return {
      type: "file",
      file: {
        filename: "document.pdf",
        file_data: `data:${part.mimeType};base64,${part.data}`,
      },
    };
  throw new Error(`Unsupported user content: ${part.type}`);
}
function message(message: LlmMessage): OpenAI.Chat.ChatCompletionMessageParam {
  if (message.role === "toolResult")
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: textContent(message.content),
    };
  if (message.role === "assistant") {
    const calls = message.content.flatMap((part) =>
      part.type === "toolCall"
        ? [
            {
              type: "function" as const,
              id: part.id,
              function: {
                name: part.name,
                arguments: part.rawArguments ?? JSON.stringify(part.arguments),
              },
            },
          ]
        : [],
    );
    const text = textContent(message.content);
    const thinking = message.content.filter(
      (part): part is Extract<LlmContentPart, { type: "thinking" }> =>
        part.type === "thinking" &&
        !part.redacted &&
        (!part.protocol || part.protocol === "openai-compatible"),
    );
    const assistant: OpenAI.Chat.ChatCompletionAssistantMessageParam & {
      reasoning_content?: string;
    } = {
      role: "assistant",
      content: text || (calls.length ? "" : " "),
      ...(calls.length ? { tool_calls: calls } : {}),
      ...(thinking.length && (calls.length || text)
        ? { reasoning_content: thinking.map((part) => part.text).join("") }
        : {}),
    };
    return assistant;
  }
  return { role: "user", content: parts(message.content).map(userPart) };
}
function history(messages: readonly LlmMessage[]) {
  const result: OpenAI.Chat.ChatCompletionMessageParam[] = [];
  const media: OpenAI.Chat.ChatCompletionContentPart[] = [];
  for (const [index, value] of messages.entries()) {
    result.push(message(value));
    if (value.role !== "toolResult") continue;
    media.push(
      ...parts(value.content)
        .filter((part) => part.type !== "text")
        .map(userPart),
    );
    // 并行工具调用的 tool 消息需要连续排列，之后才能发送 user 消息。
    if (messages[index + 1]?.role !== "toolResult" && media.length)
      result.push({ role: "user", content: media.splice(0) });
  }
  return result;
}
export function createOpenAiChatClient(
  model: string,
  credentials: InstanceCredentials,
  extraBody?: Record<string, unknown>,
) {
  let cachedSdk: OpenAI | null = null;
  const ensureSdk = async () => {
    if (cachedSdk) return cachedSdk;
    const OpenAICtor = (await loadOpenAiSdk()).default;
    cachedSdk = new OpenAICtor({
      apiKey: credentials.apiKey,
      ...(credentials.baseUrl ? { baseURL: credentials.baseUrl } : {}),
      defaultHeaders: credentials.headers ?? {},
      maxRetries: credentials.invocationMaxRetries ?? 0,
    });
    return cachedSdk;
  };
  return client(
    "openai-compatible",
    model,
    async function* (request: LlmRequest) {
      const sdk = await ensureSdk();
      const options = bodyFor(request, extraBody);
      const streaming = request.streaming ?? true;
      const body = mergeInvocationParameters(
        {
          model,
          messages: [
            { role: "system", content: request.systemPrompt },
            ...(request.dynamicSystemContext
              ? [{ role: "system", content: request.dynamicSystemContext }]
              : []),
            ...history(request.messages),
          ],
          ...(request.tools?.length || request.dynamicTools?.length
            ? {
                tools: [
                  ...(request.tools ?? []),
                  ...(request.dynamicTools ?? []),
                ].map((tool) => ({
                  type: "function",
                  function: tool,
                })),
              }
            : {}),
          ...cacheOptions(request),
          ...(streaming ? { stream_options: { include_usage: true } } : {}),
        },
        options,
      ) as OpenAI.Chat.ChatCompletionCreateParams;
      if (!streaming) delete body.stream_options;
      const transport = {
        ...(request.signal ? { signal: request.signal } : {}),
        ...(request.cacheKey && request.cacheRetention !== "none"
          ? { headers: { "x-session-affinity": request.cacheKey } }
          : {}),
      };
      const output = new Output("openai-compatible");
      const rawEvents: unknown[] | undefined =
        request.captureFullState && streaming ? [] : undefined;
      let rawResponse: unknown;
      function* consume(
        delta:
          | OpenAI.Chat.ChatCompletionChunk.Choice.Delta
          | OpenAI.Chat.ChatCompletionMessage,
      ) {
        const extended = delta as typeof delta & {
          reasoning_content?: string;
          reasoning?: string;
        };
        const reasoning = extended.reasoning_content ?? extended.reasoning;
        if (reasoning) yield output.text("thinking", reasoning);
        if (delta.content) yield output.text("text", delta.content);
        if (streaming && output.stopReason && delta.tool_calls?.length)
          throw new Error(
            "LLM stream truncated: tool call after finish_reason",
          );
        for (const [i, call] of (delta.tool_calls ?? []).entries()) {
          if (call.type && call.type !== "function") continue;
          if (!("function" in call)) continue;
          yield output.tool(
            "index" in call ? call.index : i,
            call.id,
            call.function?.name,
            call.function?.arguments,
          );
        }
      }
      function usage(value: OpenAI.CompletionUsage | null | undefined) {
        if (!value) return;
        output.usage = {
          inputTokens: value.prompt_tokens,
          outputTokens: value.completion_tokens,
          ...(value.prompt_tokens_details?.cached_tokens !== undefined
            ? { cachedInputTokens: value.prompt_tokens_details.cached_tokens }
            : {}),
          ...(value.completion_tokens_details?.reasoning_tokens !== undefined
            ? {
                reasoningTokens:
                  value.completion_tokens_details.reasoning_tokens,
              }
            : {}),
        };
      }
      function stop(reason: string | null) {
        if (reason) output.nativeFinishReason = reason;
        switch (reason) {
          case "tool_calls":
          case "function_call":
            output.stopReason = "tool_calls";
            break;
          case "length":
          case "content_filter":
          case "stop":
            output.stopReason = reason;
            break;
        }
      }
      if (streaming) {
        for await (const chunk of await sdk.chat.completions.create(
          { ...body, stream: true },
          transport,
        )) {
          rawEvents?.push(chunk);
          const choice = chunk.choices[0];
          if (choice) {
            yield* consume(choice.delta);
            stop(choice.finish_reason);
          }
          usage(chunk.usage);
        }
      } else {
        const response = await sdk.chat.completions.create(
          { ...body, stream: false },
          transport,
        );
        if (request.captureFullState) rawResponse = response;
        const choice = response.choices[0];
        if (choice) {
          yield* consume(choice.message);
          stop(choice.finish_reason);
        }
        usage(response.usage);
      }
      request.signal?.throwIfAborted();
      if (
        streaming &&
        output.content.some(
          (part) => part.type === "toolCall" && (!part.id || !part.name),
        )
      )
        throw new Error("LLM stream truncated: incomplete tool call");
      yield* output.finish(
        request.captureFullState ? { ...body, stream: streaming } : undefined,
        rawEvents ?? rawResponse,
      );
    },
  );
}
