import type Anthropic from "@anthropic-ai/sdk";
import { modelToolName } from "../../utils/tool-name.js";
import { mergeInvocationParameters } from "../request-options.js";
import type { InstanceCredentials } from "../types.js";
import { bodyFor, client, Output, parts } from "./common.js";
import type { LlmContentPart, LlmRequest } from "./types.js";

let anthropicSdkPromise: Promise<typeof import("@anthropic-ai/sdk")> | null =
  null;
function loadAnthropicSdk() {
  anthropicSdkPromise ??= import("@anthropic-ai/sdk");
  return anthropicSdkPromise;
}

/** Anthropic `/v1/messages` 缺省最大输出 token 上限，与 `model-execution.ts` 保持单一真源。 */
export const DEFAULT_ANTHROPIC_MAX_TOKENS = 16384;

function block(
  part: LlmContentPart,
): Anthropic.Messages.ContentBlockParam | undefined {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "thinking":
      if (!part.signature || (part.protocol && part.protocol !== "anthropic"))
        return undefined;
      return part.redacted
        ? { type: "redacted_thinking", data: part.signature }
        : {
            type: "thinking",
            thinking: part.text,
            signature: part.signature,
          };
    case "image":
      return {
        type: "image",
        source:
          "url" in part
            ? { type: "url", url: part.url }
            : {
                type: "base64",
                media_type:
                  part.mimeType as Anthropic.Messages.Base64ImageSource["media_type"],
                data: part.data,
              },
      };
    case "document":
      return {
        type: "document",
        source: {
          type: "base64",
          media_type: "application/pdf",
          data: part.data,
        },
      };
    case "toolCall":
      return {
        type: "tool_use",
        id: part.id,
        name: modelToolName(part.name),
        input: part.arguments,
      };
  }
}
function blocks(
  content: LlmContentPart[],
): Anthropic.Messages.ContentBlockParam[] {
  const mapped = content.map(block).filter((part) => part !== undefined);
  return mapped.length ? mapped : [{ type: "text", text: " " }];
}
export function createAnthropicClient(
  model: string,
  credentials: InstanceCredentials,
  extraBody?: Record<string, unknown>,
) {
  let cachedSdk: {
    ctor: typeof import("@anthropic-ai/sdk").default;
    sdk: Anthropic;
  } | null = null;
  const ensureSdk = async () => {
    if (cachedSdk) return cachedSdk;
    const ctor = (await loadAnthropicSdk()).default;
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
  let toolCaching = true;
  return client("anthropic", model, async function* (request: LlmRequest) {
    const { ctor: AnthropicCtor, sdk } = await ensureSdk();
    const options = bodyFor(request, extraBody);
    const streaming = request.streaming ?? true;
    const cache =
      request.cacheRetention === "none"
        ? undefined
        : {
            type: "ephemeral" as const,
            ...(request.cacheRetention === "long"
              ? { ttl: "1h" as const }
              : {}),
          };
    const messages: Anthropic.Messages.MessageParam[] = [];
    let pendingToolResults: Anthropic.Messages.ToolResultBlockParam[] | null =
      null;
    for (const message of request.messages) {
      if (message.role === "toolResult") {
        const block: Anthropic.Messages.ToolResultBlockParam = {
          type: "tool_result",
          tool_use_id: message.toolCallId,
          content:
            typeof message.content === "string"
              ? message.content
              : (blocks(message.content) as NonNullable<
                  Anthropic.Messages.ToolResultBlockParam["content"]
                >),
          ...(message.isError !== undefined
            ? { is_error: message.isError }
            : {}),
        };
        if (pendingToolResults) {
          pendingToolResults.push(block);
        } else {
          pendingToolResults = [block];
          messages.push({ role: "user", content: pendingToolResults });
        }
      } else {
        pendingToolResults = null;
        messages.push({
          role: message.role,
          content: blocks(parts(message.content)),
        });
      }
    }
    const last = [...messages]
      .reverse()
      .find((message) => message.role === "user");
    const lastBlock = Array.isArray(last?.content)
      ? last.content.at(-1)
      : undefined;
    if (cache && lastBlock && "type" in lastBlock)
      Object.assign(lastBlock, { cache_control: cache });
    const output = new Output("anthropic");
    const mergedTools = output.toolDefinitions(request);
    const cacheIndex = (request.tools?.length || mergedTools.length) - 1;
    const tools = mergedTools.map((tool, i) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
      ...(cache && toolCaching && i === cacheIndex
        ? { cache_control: cache }
        : {}),
    }));
    const body = mergeInvocationParameters(
      {
        model,
        max_tokens: DEFAULT_ANTHROPIC_MAX_TOKENS,
        system: [
          {
            type: "text",
            text: request.systemPrompt,
            ...(cache ? { cache_control: cache } : {}),
          },
          ...(request.dynamicSystemContext
            ? [{ type: "text", text: request.dynamicSystemContext }]
            : []),
        ],
        messages,
        ...(tools?.length ? { tools } : {}),
      },
      options,
    ) as Anthropic.Messages.MessageCreateParams;
    const transport = request.signal ? { signal: request.signal } : {};
    const rawEvents: unknown[] | undefined =
      request.captureFullState && streaming ? [] : undefined;
    let rawResponse: unknown;
    function usage(
      value:
        | Partial<Anthropic.Messages.Usage>
        | Anthropic.Messages.MessageDeltaUsage,
    ) {
      const cachedInputTokens =
        value.cache_read_input_tokens ?? output.usage.cachedInputTokens;
      const cacheWriteTokens =
        value.cache_creation_input_tokens ?? output.usage.cacheWriteTokens;
      output.usage = {
        inputTokens:
          value.input_tokens == null
            ? output.usage.inputTokens
            : value.input_tokens +
              (cachedInputTokens ?? 0) +
              (cacheWriteTokens ?? 0),
        outputTokens: value.output_tokens ?? output.usage.outputTokens,
        ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
        ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
      };
    }
    function stop(reason: string | null) {
      if (reason) {
        output.nativeFinishReason = reason;
        output.stopReason =
          reason === "tool_use"
            ? "tool_calls"
            : reason === "max_tokens" ||
                reason === "model_context_window_exceeded"
              ? "length"
              : reason === "refusal"
                ? "content_filter"
                : "stop";
      }
    }
    function* start(
      index: number,
      part: Anthropic.Messages.ContentBlock,
      stream: boolean,
    ) {
      switch (part.type) {
        case "text":
          if (part.text) yield output.text("text", part.text);
          break;
        case "thinking":
          yield output.text("thinking", part.thinking, true);
          if (part.signature) output.signature(part.signature);
          break;
        case "redacted_thinking":
          output.content.push({
            type: "thinking",
            text: "",
            signature: part.data,
            redacted: true,
            protocol: "anthropic",
          });
          break;
        case "tool_use":
          yield output.tool(
            index,
            part.id,
            part.name,
            stream && Object.keys(part.input as object).length === 0
              ? ""
              : JSON.stringify(part.input),
          );
          break;
      }
    }
    async function create<T>(send: () => Promise<T>): Promise<T> {
      try {
        return await send();
      } catch (error) {
        const lastTool = body.tools?.at(-1);
        if (
          !(error instanceof AnthropicCtor.APIError) ||
          error.status !== 400 ||
          !lastTool ||
          !("cache_control" in lastTool) ||
          !/cache_control/i.test(error.message) ||
          !/tool/i.test(error.message)
        )
          throw error;
        delete lastTool.cache_control;
        toolCaching = false;
        return send();
      }
    }
    let messageStopped = false;
    if (streaming) {
      for await (const event of await create(() =>
        sdk.messages.create({ ...body, stream: true }, transport),
      )) {
        rawEvents?.push(event);
        switch (event.type) {
          case "message_start":
            usage(event.message.usage);
            break;
          case "content_block_start":
            yield* start(event.index, event.content_block, true);
            break;
          case "content_block_delta":
            if (event.delta.type === "text_delta")
              yield output.text("text", event.delta.text);
            if (event.delta.type === "thinking_delta")
              yield output.text("thinking", event.delta.thinking);
            if (event.delta.type === "signature_delta")
              output.signature(event.delta.signature);
            if (event.delta.type === "input_json_delta")
              yield output.tool(event.index, "", "", event.delta.partial_json);
            break;
          case "content_block_stop": {
            const done = output.finishTool(event.index);
            if (done) yield done;
            break;
          }
          case "message_delta":
            usage(event.usage);
            stop(event.delta.stop_reason);
            break;
          case "message_stop":
            messageStopped = true;
            break;
        }
      }
    } else {
      const response = await create(() =>
        sdk.messages.create({ ...body, stream: false }, transport),
      );
      if (request.captureFullState) rawResponse = response;
      for (const [index, part] of response.content.entries())
        yield* start(index, part, false);
      usage(response.usage);
      stop(response.stop_reason);
    }
    request.signal?.throwIfAborted();
    if (streaming && !messageStopped)
      throw new Error("LLM stream truncated: missing message_stop");
    yield* output.finish(
      request.captureFullState ? { ...body, stream: streaming } : undefined,
      rawEvents ?? rawResponse,
    );
  });
}
