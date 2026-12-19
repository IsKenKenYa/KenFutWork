import { randomUUID } from "node:crypto";
import {
  buildMediaDriverAgentSystemPrompt,
  type MediaDriverAgentChatRequest,
  type MediaDriverAgentChatResponse,
  type MediaDriverAgentToolEvent,
  type MediaDriverFetchUrlResponse,
  type MediaDriverPreview,
} from "@kenfutwork/shared";
import { renderInstanceHeaders } from "../../providers/instance-headers.js";
import type {
  LlmClient,
  LlmContentPart,
  LlmMessage,
  LlmToolDefinition,
} from "../../providers/llm/types.js";
import { resolveInstanceLlmClient } from "../../providers/resolve.js";
import type { LocalActor } from "../local-instance/types.js";
import type { ModelProviderService } from "../model-providers/model-provider-service.js";
import { MediaDriverFileError } from "./preview.js";
import type { MediaDriverService } from "./service.js";

const DOC_FETCH_TIMEOUT_MS = 15_000;
const DOC_MAX_BYTES = 2 * 1024 * 1024;
const DOC_MAX_CHARS = 32_000;
const MAX_AGENT_ROUNDS = 6;

const AGENT_TOOLS: readonly LlmToolDefinition[] = [
  {
    name: "fetchDocUrl",
    description:
      "读取用户提供的公开 HTTP/HTTPS 接口文档链接、Markdown 页面或 OpenAPI JSON，返回可读纯文本内容（最多 32000 字符）。仅用于查阅文档，不发送用户密钥。",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "待读取的完整 HTTP 或 HTTPS 文档链接。",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "readDriverSource",
    description:
      "读取当前正在编辑或本轮刚生成的完整媒体驱动 TypeScript 源码与目标 driverId。每次修改驱动前先调用。",
    parameters: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "submitDriver",
    description:
      "提交完整的自包含 TypeScript 媒体驱动源码（不含 Markdown 围栏），使用 KenFutWork 真实编译器与 manifest 校验器执行静态检查。失败时请根据报错修正后重新提交。",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          description: "完整自包含的 TypeScript 源码文本，禁止包含代码围栏。",
        },
      },
      required: ["source"],
      additionalProperties: false,
    },
  },
];

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<\/(?:p|div|li|tr|h[1-6]|pre|code|section|article|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function assertSafePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new MediaDriverFileError(
      "链接格式无效，请填写完整的 HTTP/HTTPS 地址",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new MediaDriverFileError("仅支持 HTTP 或 HTTPS 链接");
  }
  if (parsed.username || parsed.password) {
    throw new MediaDriverFileError("链接不能包含账号或密码");
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "169.254.169.254" ||
    host === "metadata.google.internal" ||
    host === "0.0.0.0"
  ) {
    throw new MediaDriverFileError("拒绝访问受保护的内网元数据地址");
  }
  return parsed;
}

/** 从直接下载链接获取 .ts 媒体驱动源码（避免浏览器跨域，拦截网页/登录页）。 */
export async function fetchMediaDriverFromUrl(
  rawUrl: string,
  maxBytes: number,
  fetchFn: typeof fetch = fetch,
): Promise<MediaDriverFetchUrlResponse> {
  const parsed = assertSafePublicUrl(rawUrl);
  const response = await fetchFn(parsed.toString(), {
    method: "GET",
    headers: { Accept: "text/plain, text/typescript, */*" },
    signal: AbortSignal.timeout(DOC_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new MediaDriverFileError(`下载驱动文件失败：HTTP ${response.status}`);
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.byteLength === 0 || buf.byteLength > maxBytes) {
    throw new MediaDriverFileError(
      "下载的文件为空或超过大小限制，请确认是否为 .ts 驱动直链",
    );
  }
  const source = buf.toString("utf8");
  const trimmed = source.trimStart();
  if (
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed) ||
    (response.headers.get("content-type")?.includes("text/html") &&
      !source.includes("export const manifest"))
  ) {
    throw new MediaDriverFileError(
      "链接返回的是网页而不是 .ts 驱动源码，请填写原始文件直链",
    );
  }
  const seg = parsed.pathname.split("/").filter(Boolean).at(-1) ?? "driver.ts";
  const fileName = seg.endsWith(".ts") ? seg : `${seg}.ts`;
  return { source, fileName };
}

async function fetchDocContent(
  rawUrl: string,
  fetchFn: typeof fetch,
): Promise<string> {
  const parsed = assertSafePublicUrl(rawUrl);
  const response = await fetchFn(parsed.toString(), {
    method: "GET",
    headers: {
      Accept: "text/markdown, text/plain, application/json, text/html;q=0.9",
      "User-Agent": "KenFutWork-MediaDriverAgent/1.0",
    },
    signal: AbortSignal.timeout(DOC_FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`文档页面返回 HTTP ${response.status}`);
  }
  const buf = Buffer.from(await response.arrayBuffer());
  if (buf.byteLength > DOC_MAX_BYTES) {
    throw new Error("文档体积超过 2 MB，请提供具体的单个接口页面链接");
  }
  const rawText = buf.toString("utf8");
  const contentType = response.headers.get("content-type") ?? "";
  const readable =
    contentType.includes("text/html") || /^\s*<(?:!doctype|html)/i.test(rawText)
      ? stripHtmlToText(rawText)
      : rawText;
  if (readable.length > DOC_MAX_CHARS) {
    return `${readable.slice(0, DOC_MAX_CHARS)}\n\n[文档过长，已截断前 ${DOC_MAX_CHARS} 字符]`;
  }
  return readable;
}

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:ts|typescript)?\r?\n([\s\S]*?)\r?\n```$/i.exec(
    trimmed,
  );
  return fenced?.[1] ?? raw;
}

function extractText(parts: readonly LlmContentPart[]): string {
  return parts
    .filter(
      (part): part is { type: "text"; text: string } => part.type === "text",
    )
    .map((part) => part.text)
    .join("")
    .trim();
}

export async function runMediaDriverAgentChat(options: {
  actor: LocalActor;
  input: MediaDriverAgentChatRequest;
  modelProviders: Pick<ModelProviderService, "resolveCredentials">;
  mediaDrivers: Pick<MediaDriverService, "preview">;
  llmFactory?: (
    credentials: Awaited<
      ReturnType<ModelProviderService["resolveCredentials"]>
    >,
    modelId: string,
  ) => LlmClient;
  fetchFn?: typeof fetch;
}): Promise<MediaDriverAgentChatResponse> {
  const { actor, input, modelProviders, mediaDrivers } = options;
  const fetchFn = options.fetchFn ?? fetch;

  const credentials = await modelProviders.resolveCredentials(
    actor,
    input.providerId,
  );
  if (
    credentials.protocol !== "openai-compatible" &&
    credentials.protocol !== "anthropic" &&
    credentials.protocol !== "gemini"
  ) {
    throw new MediaDriverFileError(
      "请选择支持对话的语言模型供应商来运行驱动分析助手。",
    );
  }

  const probeId = randomUUID();
  const renderedHeaders = renderInstanceHeaders(credentials.headers, {
    sessionId: probeId,
    threadId: probeId,
  });
  const llm = options.llmFactory
    ? options.llmFactory(credentials, input.modelId)
    : resolveInstanceLlmClient(credentials.protocol, input.modelId, {
        apiKey: credentials.apiKey,
        ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
        ...(renderedHeaders ? { headers: renderedHeaders } : {}),
        ...(credentials.useResponsesApi !== undefined
          ? { useResponsesApi: credentials.useResponsesApi }
          : {}),
        ...(credentials.responsesApi !== undefined
          ? { responsesApi: credentials.responsesApi }
          : {}),
      });

  const systemPrompt = buildMediaDriverAgentSystemPrompt({
    editingDriverId: input.editingDriverId,
    currentSource: input.currentSource,
  });

  const messages: LlmMessage[] = input.messages.map((item) =>
    item.role === "user"
      ? { role: "user", content: item.content }
      : { role: "assistant", content: [{ type: "text", text: item.content }] },
  );

  const toolEvents: MediaDriverAgentToolEvent[] = [];
  let latestSource = input.currentSource ?? "";
  let generatedSource: string | undefined;
  let validatedPreview: MediaDriverPreview | undefined;
  let finalReply = "";

  for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
    const result = await llm.complete({
      systemPrompt,
      messages,
      tools: AGENT_TOOLS,
      streaming: false,
    });
    messages.push(result.assistantMessage);

    const toolCalls = result.assistantMessage.content.filter(
      (part) => part.type === "toolCall",
    );
    const replyText = extractText(result.assistantMessage.content);
    if (replyText) {
      finalReply = replyText;
    }
    if (toolCalls.length === 0) {
      break;
    }

    for (const call of toolCalls) {
      if (call.name === "fetchDocUrl") {
        const url =
          typeof call.arguments.url === "string" ? call.arguments.url : "";
        try {
          const text = await fetchDocContent(url, fetchFn);
          toolEvents.push({
            name: "fetchDocUrl",
            status: "success",
            summary: `已读取文档：${url}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: text,
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "读取文档失败";
          toolEvents.push({
            name: "fetchDocUrl",
            status: "error",
            summary: `读取失败：${msg}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: msg,
            isError: true,
          });
        }
        continue;
      }

      if (call.name === "readDriverSource") {
        if (!latestSource.trim()) {
          toolEvents.push({
            name: "readDriverSource",
            status: "error",
            summary: "当前尚无已载入的驱动源码",
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: "当前尚无可读取的驱动源码。",
            isError: true,
          });
        } else {
          toolEvents.push({
            name: "readDriverSource",
            status: "success",
            summary: "已读取当前驱动源码",
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              editingDriverId: input.editingDriverId ?? null,
              source: latestSource,
            }),
          });
        }
        continue;
      }

      if (call.name === "submitDriver") {
        const rawSource =
          typeof call.arguments.source === "string"
            ? stripCodeFences(call.arguments.source)
            : "";
        try {
          const previewFile = await mediaDrivers.preview(actor, rawSource);
          if (
            input.editingDriverId &&
            previewFile.manifest.id !== input.editingDriverId
          ) {
            throw new MediaDriverFileError(
              `修改已有驱动时 manifest.id 必须保持为 ${input.editingDriverId}`,
            );
          }
          const { compiledCode: _compiled, ...preview } = previewFile;
          latestSource = rawSource;
          generatedSource = rawSource;
          validatedPreview = preview;
          toolEvents.push({
            name: "submitDriver",
            status: "success",
            summary: `校验通过：${preview.manifest.name}（${preview.manifest.models.length} 个模型）`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: JSON.stringify({
              ok: true,
              manifest: preview.manifest,
              methods: preview.methods,
              validation: preview.validation,
              notice:
                "静态检查通过并已展示在右侧预览。请用一句简短中文提示用户点击「使用此代码」或「下载 .ts 文件」，然后结束回复。",
            }),
          });
        } catch (error) {
          const msg =
            error instanceof Error ? error.message : "驱动文件校验失败";
          toolEvents.push({
            name: "submitDriver",
            status: "error",
            summary: `校验未通过：${msg}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: `静态校验失败：${msg}。请根据错误修复后重新提交完整源码。`,
            isError: true,
          });
        }
        continue;
      }

      messages.push({
        role: "toolResult",
        toolCallId: call.id,
        name: call.name,
        content: `未知工具：${call.name}`,
        isError: true,
      });
    }
  }

  if (!finalReply && validatedPreview) {
    finalReply = `驱动文件（${validatedPreview.manifest.name}）已通过静态检查，请在右侧查看模型与源码，点击「使用此代码」或「下载 .ts 文件」。`;
  }

  return {
    reply: finalReply || "已完成分析，请补充接口细节继续对话。",
    toolEvents,
    ...(generatedSource ? { generatedSource } : {}),
    ...(validatedPreview ? { preview: validatedPreview } : {}),
  };
}
