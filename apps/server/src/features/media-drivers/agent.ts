import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import {
  buildMediaDriverAgentSystemPrompt,
  type MediaDriverAgentChatRequest,
  type MediaDriverAgentChatResponse,
  type MediaDriverAgentToolEvent,
  type MediaDriverFetchUrlResponse,
  type MediaDriverPreview,
} from "@kenfutwork/shared";
import { type DefaultTreeAdapterTypes, parse } from "parse5";
import { renderInstanceHeaders } from "../../providers/instance-headers.js";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmContentPart,
  LlmMessage,
  LlmToolDefinition,
} from "../../providers/llm/types.js";
import { resolveInstanceLlmClient } from "../../providers/resolve.js";
import type { BrowserService } from "../browser/fetch-page.js";
import type { LocalActor } from "../local-instance/types.js";
import type { ModelProviderService } from "../model-providers/model-provider-service.js";
import { MediaDriverFileError } from "./preview.js";
import type { MediaDriverService } from "./service.js";

const DOC_FETCH_TIMEOUT_MS = 15_000;
const DOC_MAX_BYTES = 2 * 1024 * 1024;
const DOC_MAX_CHARS = 32_000;
const DOC_CONTEXT_MAX_CHARS = 28_000;
const MAX_AGENT_ROUNDS = 20;
const MAX_REDIRECT_HOPS = 5;

export type HostResolverFn = (hostname: string) => Promise<string[]>;

export type MediaDriverAgentStreamEvent =
  | { type: "delta"; text: string }
  | { type: "tool"; event: MediaDriverAgentToolEvent }
  | {
      type: "preview";
      generatedSource: string;
      preview: MediaDriverPreview;
    };

/** 媒体驱动助手复用的第一方 CDP 浏览器子集接口（BrowserService 天然满足）。 */
export interface MediaDriverAgentBrowser {
  cdp: Pick<
    BrowserService["cdp"],
    "status" | "connect" | "navigate" | "snapshot" | "click" | "scroll" | "wait"
  >;
}

async function defaultResolveHost(hostname: string): Promise<string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((item) => item.address);
}

const CORE_AGENT_TOOLS: readonly LlmToolDefinition[] = [
  {
    name: "fetchDocUrl",
    description:
      "读取用户提供的公开 HTTP/HTTPS 接口文档链接、Markdown 页面或 OpenAPI JSON（最多 32000 字符）；遇到 JS 渲染的 SPA 文档页时会自动切换到真实浏览器渲染读取。仅用于查阅文档，不发送用户密钥。",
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

const BROWSER_AGENT_TOOLS: readonly LlmToolDefinition[] = [
  {
    name: "browser_navigate",
    description:
      "复用本软件内置 CDP 真实浏览器打开接口文档网址，等待脚本渲染后返回完整正文与可点击元素列表（含 selector）。适用于 Apifox、Swagger、Redoc、飞书、GitBook、Mintlify 等无 llms.txt 的前端渲染文档。",
    parameters: {
      type: "object",
      properties: {
        url: {
          type: "string",
          description: "待用浏览器打开的完整 HTTP 或 HTTPS 文档链接。",
        },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "browser_click",
    description:
      "在当前浏览器页面点击指定元素（如侧栏接口目录、cURL/响应示例标签或展开按钮），等待渲染后返回最新页面正文与可交互元素。优先传 text（元素可见文字，如“创建生图任务”）或从快照 hint 获取的 CSS selector。",
    parameters: {
      type: "object",
      properties: {
        text: {
          type: "string",
          description:
            "待点击元素的可见文字（推荐用于侧栏目录、选项卡与按钮）。",
        },
        selector: {
          type: "string",
          description: "从页面元素 hint 中获取的 CSS 选择器或链接定位。",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_scroll",
    description:
      "在当前浏览器页面向上或向下滚动以加载长文档内容，并返回最新快照。",
    parameters: {
      type: "object",
      properties: {
        direction: {
          type: "string",
          enum: ["down", "up"],
          description: "滚动方向：down 向下，up 向上。",
        },
      },
      required: ["direction"],
      additionalProperties: false,
    },
  },
];

const WEB_SEARCH_AGENT_TOOL: LlmToolDefinition = {
  name: "web_search",
  description:
    "联网搜索平台最新的官方 API 接口文档链接（仅在用户未提供具体链接时使用）。",
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description: "搜索关键词，例如平台名称加 API 文档与模型名。",
      },
    },
    required: ["query"],
    additionalProperties: false,
  },
};

function looksLikeJsShell(rawHtml: string, readable: string): boolean {
  const lowerHtml = rawHtml.toLowerCase();
  const lowerText = readable.toLowerCase();
  if (
    lowerText.includes("enable javascript") ||
    lowerText.includes("javascript is required") ||
    lowerText.includes("please enable js") ||
    lowerText.includes("需要启用 javascript")
  ) {
    return true;
  }
  const hasAppShell =
    /<div\s+id=["'](?:root|app|__next|__nuxt|swagger-ui|redoc)["']/i.test(
      rawHtml,
    ) ||
    lowerHtml.includes("apifox") ||
    lowerHtml.includes("swagger-ui") ||
    lowerHtml.includes("redoc") ||
    lowerHtml.includes("__next_data__") ||
    lowerHtml.includes('type="module"');
  return hasAppShell && readable.length < 400;
}

function formatBrowserSnapshot(snap: {
  url: string;
  title: string;
  text: string;
  elements: Array<{ tag: string; text: string; hint: string }>;
}): string {
  const interactive = snap.elements
    .filter((el) => el.text.trim() && el.hint.trim())
    .slice(0, 100)
    .map(
      (el) => `- [${el.tag}] ${el.text.trim()} (selector: ${el.hint.trim()})`,
    )
    .join("\n");
  const body =
    snap.text.length > DOC_MAX_CHARS - 4000
      ? `${snap.text.slice(0, DOC_MAX_CHARS - 4000)}\n\n[正文已截断]`
      : snap.text;
  return [
    `URL: ${snap.url}`,
    `Title: ${snap.title}`,
    "",
    body,
    interactive ? `\n可点击元素：\n${interactive}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function ensureCdpConnected(
  browser: MediaDriverAgentBrowser,
): Promise<void> {
  const current = browser.cdp.status();
  if (current.status === "connected") return;
  const connected = await browser.cdp.connect({ headless: true });
  if (connected.status !== "connected") {
    throw new Error(
      connected.status === "error"
        ? connected.message
        : "内置浏览器未能完成连接，请检查本机是否已安装 Chrome 或 Edge。",
    );
  }
}

async function openUrlInCdpBrowser(
  browser: MediaDriverAgentBrowser,
  rawUrl: string,
  resolveHost: HostResolverFn,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const parsed = await assertSafePublicUrl(rawUrl, resolveHost);
  await ensureCdpConnected(browser);
  signal?.throwIfAborted();
  let snap = await browser.cdp.navigate(parsed.toString());
  await assertSafePublicUrl(snap.url, resolveHost);
  // SPA（New API / Apifox / Swagger / Mintlify）首帧常处于骨架加载态，轮询等待正文稳定。
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (snap.text.trim().length >= 500) break;
    await browser.cdp.wait({ ms: 800 }).catch(() => undefined);
    signal?.throwIfAborted();
    const resnap = await browser.cdp.snapshot();
    await assertSafePublicUrl(resnap.url, resolveHost);
    if (resnap.text.trim().length > snap.text.trim().length) {
      snap = resnap;
    } else if (snap.text.trim().length >= 200) {
      break;
    }
  }
  return formatBrowserSnapshot(snap);
}

function appendDocExcerpt(
  existing: string,
  label: string,
  content: string,
): string {
  const trimmed = content.trim();
  if (!trimmed) return existing;
  const snippet = trimmed.slice(0, 10_000);
  const block = `[已读取资料: ${label}]\n${snippet}`;
  const combined = existing ? `${existing}\n\n${block}` : block;
  return combined.length > DOC_CONTEXT_MAX_CHARS
    ? combined.slice(combined.length - DOC_CONTEXT_MAX_CHARS)
    : combined;
}

const SKIP_HTML_TAGS = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
]);
const BLOCK_HTML_TAGS = new Set([
  "p",
  "div",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "pre",
  "section",
  "article",
  "blockquote",
  "header",
  "footer",
  "main",
  "table",
  "br",
  "hr",
]);

function stripHtmlToText(html: string): string {
  const document = parse(html);
  const chunks: string[] = [];

  const walk = (node: DefaultTreeAdapterTypes.Node) => {
    if ("value" in node && node.nodeName === "#text") {
      chunks.push(node.value);
      return;
    }
    if ("tagName" in node) {
      const tag = node.tagName.toLowerCase();
      if (SKIP_HTML_TAGS.has(tag)) return;
      if (tag === "br" || tag === "hr") {
        chunks.push("\n");
        return;
      }
      const isBlock = BLOCK_HTML_TAGS.has(tag);
      if (isBlock) chunks.push("\n");
      if ("childNodes" in node && Array.isArray(node.childNodes)) {
        for (const child of node.childNodes) walk(child);
      }
      if (isBlock) chunks.push("\n");
      return;
    }
    if ("childNodes" in node && Array.isArray(node.childNodes)) {
      for (const child of node.childNodes) walk(child);
    }
  };

  walk(document);
  return chunks
    .join("")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isPublicIpv4(ip: string): boolean {
  const parts = ip.split(".").map((segment) => Number(segment));
  if (
    parts.length !== 4 ||
    parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)
  ) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 192 && b === 0) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  return true;
}

function isPublicIpAddress(rawIp: string): boolean {
  const ip =
    rawIp
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  const version = isIP(ip);
  if (version === 4) return isPublicIpv4(ip);
  if (version !== 6) return false;
  if (ip === "::" || ip === "::1") return false;
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (isIP(tail) === 4) return isPublicIpv4(tail);
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1] ?? "0", 16);
      const lo = Number.parseInt(hexMatch[2] ?? "0", 16);
      return isPublicIpv4(
        `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`,
      );
    }
    return false;
  }
  if (/^(?:fc|fd)[0-9a-f]{2}:/.test(ip)) return false;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return false;
  if (ip.startsWith("ff")) return false;
  return true;
}

function isProxyFakeIpAddress(rawIp: string): boolean {
  const ip =
    rawIp
      .replace(/^\[|\]$/g, "")
      .split("%")[0]
      ?.toLowerCase() ?? "";
  const version = isIP(ip);
  if (version === 4) {
    const parts = ip.split(".").map((segment) => Number(segment));
    return (
      parts.length === 4 &&
      parts[0] === 198 &&
      (parts[1] === 18 || parts[1] === 19)
    );
  }
  if (version === 6) {
    return ip.startsWith("2001:2::") || ip.startsWith("2001:0002:0000:");
  }
  return false;
}

async function assertSafePublicUrl(
  rawUrl: string,
  resolveHost: HostResolverFn,
): Promise<URL> {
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
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const bareHost = host.replace(/^\[|\]$/g, "");
  if (
    !bareHost ||
    bareHost === "localhost" ||
    bareHost.endsWith(".localhost") ||
    bareHost.endsWith(".local") ||
    bareHost.endsWith(".internal") ||
    bareHost.endsWith(".home.arpa")
  ) {
    throw new MediaDriverFileError("拒绝访问本机或内网地址");
  }
  if (isIP(bareHost) !== 0) {
    if (!isPublicIpAddress(bareHost)) {
      throw new MediaDriverFileError("拒绝访问本机或内网地址");
    }
    return parsed;
  }
  let addresses: string[];
  try {
    addresses = await resolveHost(bareHost);
  } catch {
    throw new MediaDriverFileError("无法解析链接域名，请检查地址是否正确");
  }
  if (
    addresses.length === 0 ||
    addresses.some(
      (addr) => !isPublicIpAddress(addr) && !isProxyFakeIpAddress(addr),
    )
  ) {
    throw new MediaDriverFileError("拒绝访问解析到内网或回环地址的链接");
  }
  return parsed;
}

async function readResponseBytesWithLimit(
  response: Response,
  maxBytes: number,
  tooLargeMessage: string,
): Promise<Buffer> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new MediaDriverFileError(tooLargeMessage);
  }
  if (!response.body) {
    const buf = Buffer.from(await response.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new MediaDriverFileError(tooLargeMessage);
    }
    return buf;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new MediaDriverFileError(tooLargeMessage);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

async function fetchPublicWithLimit(options: {
  rawUrl: string;
  headers: Record<string, string>;
  maxBytes: number;
  tooLargeMessage: string;
  fetchFn: typeof fetch;
  resolveHost: HostResolverFn;
  signal?: AbortSignal | undefined;
}): Promise<{ response: Response; body: Buffer; finalUrl: URL }> {
  options.signal?.throwIfAborted();
  let currentUrl = await assertSafePublicUrl(
    options.rawUrl,
    options.resolveHost,
  );
  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    options.signal?.throwIfAborted();
    const timeoutSignal = AbortSignal.timeout(DOC_FETCH_TIMEOUT_MS);
    const fetchSignal = options.signal
      ? AbortSignal.any([timeoutSignal, options.signal])
      : timeoutSignal;
    const response = await options.fetchFn(currentUrl.toString(), {
      method: "GET",
      headers: options.headers,
      redirect: "manual",
      signal: fetchSignal,
    });
    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      await response.body?.cancel().catch(() => {});
      const location = response.headers.get("location");
      if (!location) {
        throw new MediaDriverFileError("重定向响应缺少目标地址");
      }
      if (hop === MAX_REDIRECT_HOPS) {
        throw new MediaDriverFileError("链接重定向次数过多");
      }
      currentUrl = await assertSafePublicUrl(
        new URL(location, currentUrl).toString(),
        options.resolveHost,
      );
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new MediaDriverFileError(`请求链接失败：HTTP ${response.status}`);
    }
    const body = await readResponseBytesWithLimit(
      response,
      options.maxBytes,
      options.tooLargeMessage,
    );
    return { response, body, finalUrl: currentUrl };
  }
  throw new MediaDriverFileError("链接重定向次数过多");
}

/** 从直接下载链接获取 .ts 媒体驱动源码（避免浏览器跨域，拦截内网地址与网页/登录页）。 */
export async function fetchMediaDriverFromUrl(
  rawUrl: string,
  maxBytes: number,
  fetchFn: typeof fetch = fetch,
  resolveHost: HostResolverFn = defaultResolveHost,
): Promise<MediaDriverFetchUrlResponse> {
  const { response, body, finalUrl } = await fetchPublicWithLimit({
    rawUrl,
    headers: { Accept: "text/plain, text/typescript, */*" },
    maxBytes,
    tooLargeMessage: "下载的文件超过大小限制，请确认是否为 .ts 驱动直链",
    fetchFn,
    resolveHost,
  });
  if (body.byteLength === 0) {
    throw new MediaDriverFileError("下载的文件为空，请确认是否为 .ts 驱动直链");
  }
  const source = body.toString("utf8");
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
  const seg =
    finalUrl.pathname.split("/").filter(Boolean).at(-1) ?? "driver.ts";
  const fileName = seg.endsWith(".ts") ? seg : `${seg}.ts`;
  return { source, fileName };
}

async function fetchDocContent(
  rawUrl: string,
  fetchFn: typeof fetch,
  resolveHost: HostResolverFn,
  browser?: MediaDriverAgentBrowser,
  signal?: AbortSignal,
): Promise<{ text: string; viaBrowser: boolean }> {
  try {
    const { response, body, finalUrl } = await fetchPublicWithLimit({
      rawUrl,
      headers: {
        Accept: "text/markdown, text/plain, application/json, text/html;q=0.9",
        "User-Agent": "KenFutWork-MediaDriverAgent/1.0",
      },
      maxBytes: DOC_MAX_BYTES,
      tooLargeMessage: "文档体积超过 2 MB，请提供具体的单个接口页面链接",
      fetchFn,
      resolveHost,
      signal,
    });
    const rawText = body.toString("utf8");
    const contentType = response.headers.get("content-type") ?? "";
    const isHtml =
      contentType.includes("text/html") ||
      /^\s*<(?:!doctype|html)/i.test(rawText);
    const readable = isHtml ? stripHtmlToText(rawText) : rawText;
    if (isHtml && browser && looksLikeJsShell(rawText, readable)) {
      signal?.throwIfAborted();
      try {
        const rendered = await openUrlInCdpBrowser(
          browser,
          finalUrl.toString(),
          resolveHost,
          signal,
        );
        return { text: rendered, viaBrowser: true };
      } catch (browserError) {
        if (signal?.aborted) throw browserError;
        if (browserError instanceof MediaDriverFileError) throw browserError;
        // 浏览器不可用时退回已有静态内容，不掩盖原始提取文本。
      }
    }
    if (readable.length > DOC_MAX_CHARS) {
      return {
        text: `${readable.slice(0, DOC_MAX_CHARS)}\n\n[文档过长，已截断前 ${DOC_MAX_CHARS} 字符]`,
        viaBrowser: false,
      };
    }
    return { text: readable, viaBrowser: false };
  } catch (error) {
    if (signal?.aborted) throw error;
    if (
      browser &&
      error instanceof MediaDriverFileError &&
      /HTTP (?:401|403|406|429)/.test(error.message)
    ) {
      const rendered = await openUrlInCdpBrowser(
        browser,
        rawUrl,
        resolveHost,
        signal,
      );
      return { text: rendered, viaBrowser: true };
    }
    throw error;
  }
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
  mediaDrivers: Pick<MediaDriverService, "preview"> &
    Partial<Pick<MediaDriverService, "maxSourceBytes">>;
  browser?: MediaDriverAgentBrowser | undefined;
  webSearch?: ((query: string) => Promise<string>) | undefined;
  signal?: AbortSignal | undefined;
  onEvent?: ((event: MediaDriverAgentStreamEvent) => void) | undefined;
  llmFactory?: (
    credentials: Awaited<
      ReturnType<ModelProviderService["resolveCredentials"]>
    >,
    modelId: string,
  ) => LlmClient;
  fetchFn?: typeof fetch;
  resolveHost?: HostResolverFn;
}): Promise<MediaDriverAgentChatResponse> {
  const { actor, input, modelProviders, mediaDrivers, browser, webSearch } =
    options;
  const fetchFn = options.fetchFn ?? fetch;
  const resolveHost = options.resolveHost ?? defaultResolveHost;
  const onEvent = options.onEvent;
  const signal = options.signal;

  if (input.currentSource && mediaDrivers.maxSourceBytes) {
    const maxBytes = await mediaDrivers.maxSourceBytes(actor);
    if (Buffer.byteLength(input.currentSource, "utf8") > maxBytes) {
      throw new MediaDriverFileError(
        `当前驱动源码超过实例大小限制（${maxBytes} 字节）`,
      );
    }
  }

  const credentials = await modelProviders.resolveCredentials(
    actor,
    input.providerId,
    input.modelId,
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
  const modelRow = credentials.models?.find(
    (model) => model.id === input.modelId,
  );
  if (credentials.models && credentials.models.length > 0) {
    if (
      !modelRow ||
      modelRow.enabled === false ||
      modelRow.capability !== "chat"
    ) {
      throw new MediaDriverFileError(
        "所选模型已停用或不支持对话，请在供应商设置中重新选择。",
      );
    }
  }

  const probeId = randomUUID();
  const renderedHeaders = renderInstanceHeaders(credentials.headers, {
    sessionId: probeId,
    threadId: probeId,
  });
  const llm = options.llmFactory
    ? options.llmFactory(credentials, input.modelId)
    : resolveInstanceLlmClient(
        credentials.protocol,
        input.modelId,
        {
          apiKey: credentials.apiKey,
          ...(credentials.baseUrl ? { baseUrl: credentials.baseUrl } : {}),
          ...(renderedHeaders ? { headers: renderedHeaders } : {}),
          ...(credentials.useResponsesApi !== undefined
            ? { useResponsesApi: credentials.useResponsesApi }
            : {}),
          ...(credentials.responsesApi !== undefined
            ? { responsesApi: credentials.responsesApi }
            : {}),
        },
        structuredClone(modelRow?.extraBody),
      );

  const activeTools: LlmToolDefinition[] = [
    ...CORE_AGENT_TOOLS,
    ...(browser ? BROWSER_AGENT_TOOLS : []),
    ...(webSearch ? [WEB_SEARCH_AGENT_TOOL] : []),
  ];

  const systemPrompt = buildMediaDriverAgentSystemPrompt({
    editingDriverId: input.editingDriverId,
    currentSource: input.currentSource,
  });
  const dynamicSystemContext = input.docContext?.trim()
    ? `以下是前几轮已经读取并核实的接口文档摘录（无需重复抓取，如有缺漏可继续浏览）：\n\n${input.docContext.trim()}`
    : undefined;

  const messages: LlmMessage[] = input.messages.map((item) =>
    item.role === "user"
      ? { role: "user", content: item.content }
      : { role: "assistant", content: [{ type: "text", text: item.content }] },
  );

  const toolEvents: MediaDriverAgentToolEvent[] = [];
  const pushTool = (event: MediaDriverAgentToolEvent) => {
    if (event.status !== "running") {
      toolEvents.push(event);
    }
    onEvent?.({ type: "tool", event });
  };

  let latestSource = input.currentSource ?? "";
  let docContext = input.docContext ?? "";
  let generatedSource: string | undefined;
  let validatedPreview: MediaDriverPreview | undefined;
  let finalReply = "";
  let emittedTextInPreviousRound = false;
  let navigatedPublicPageInRun = false;

  const completeRound = async (): Promise<LlmCompletionResult> => {
    const req = {
      systemPrompt,
      ...(dynamicSystemContext ? { dynamicSystemContext } : {}),
      messages,
      tools: activeTools,
      ...(signal ? { signal } : {}),
    };
    if (!onEvent) {
      return llm.complete({ ...req, streaming: false });
    }
    let doneResult: LlmCompletionResult | null = null;
    let emittedInThisRound = false;
    for await (const ev of llm.stream({ ...req, streaming: true })) {
      signal?.throwIfAborted();
      if (ev.type === "text_delta" && ev.delta) {
        if (!emittedInThisRound && emittedTextInPreviousRound) {
          onEvent({ type: "delta", text: "\n\n" });
        }
        emittedInThisRound = true;
        onEvent({ type: "delta", text: ev.delta });
      } else if (ev.type === "done") {
        doneResult = ev;
      }
    }
    signal?.throwIfAborted();
    if (emittedInThisRound) {
      emittedTextInPreviousRound = true;
    }
    if (doneResult) return doneResult;
    return llm.complete({ ...req, streaming: false });
  };

  for (let round = 0; round < MAX_AGENT_ROUNDS; round++) {
    signal?.throwIfAborted();
    const result = await completeRound();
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
      signal?.throwIfAborted();
      if (call.name === "fetchDocUrl") {
        const url =
          typeof call.arguments.url === "string" ? call.arguments.url : "";
        pushTool({
          name: "fetchDocUrl",
          status: "running",
          summary: `正在读取文档：${url}`,
        });
        try {
          const fetched = await fetchDocContent(
            url,
            fetchFn,
            resolveHost,
            browser,
            signal,
          );
          if (fetched.viaBrowser) {
            navigatedPublicPageInRun = true;
          }
          docContext = appendDocExcerpt(docContext, url, fetched.text);
          pushTool({
            name: "fetchDocUrl",
            status: "success",
            summary: fetched.viaBrowser
              ? `已通过内置浏览器渲染读取：${url}`
              : `已读取文档：${url}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: fetched.text,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg = error instanceof Error ? error.message : "读取文档失败";
          pushTool({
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

      if (call.name === "browser_navigate" && browser) {
        const url =
          typeof call.arguments.url === "string" ? call.arguments.url : "";
        pushTool({
          name: "browser_navigate",
          status: "running",
          summary: `正在用内置浏览器打开：${url}`,
        });
        try {
          const rendered = await openUrlInCdpBrowser(
            browser,
            url,
            resolveHost,
            signal,
          );
          navigatedPublicPageInRun = true;
          docContext = appendDocExcerpt(docContext, url, rendered);
          pushTool({
            name: "browser_navigate",
            status: "success",
            summary: `浏览器已渲染：${url}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: rendered,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg =
            error instanceof Error ? error.message : "浏览器打开页面失败";
          pushTool({
            name: "browser_navigate",
            status: "error",
            summary: `浏览器打开失败：${msg}`,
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

      if (call.name === "browser_click" && browser) {
        const selector =
          typeof call.arguments.selector === "string"
            ? call.arguments.selector.trim()
            : "";
        const text =
          typeof call.arguments.text === "string"
            ? call.arguments.text.trim()
            : "";
        const label = text || selector;
        pushTool({
          name: "browser_click",
          status: "running",
          summary: `正在点击页面元素：${label}`,
        });
        try {
          if (!navigatedPublicPageInRun) {
            throw new MediaDriverFileError(
              "请先通过 browser_navigate 或 fetchDocUrl 打开公开接口文档页，再执行点击操作",
            );
          }
          if (!selector && !text) {
            throw new MediaDriverFileError(
              "请提供待点击元素的 text 或 selector",
            );
          }
          await ensureCdpConnected(browser);
          signal?.throwIfAborted();
          await browser.cdp.click({
            ...(selector ? { selector } : {}),
            ...(text ? { text } : {}),
          });
          await browser.cdp.wait({ ms: 1000 }).catch(() => undefined);
          signal?.throwIfAborted();
          const snap = await browser.cdp.snapshot();
          await assertSafePublicUrl(snap.url, resolveHost);
          const rendered = formatBrowserSnapshot(snap);
          docContext = appendDocExcerpt(docContext, snap.url, rendered);
          pushTool({
            name: "browser_click",
            status: "success",
            summary: `已点击「${label}」· ${snap.title || snap.url}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: rendered,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg = error instanceof Error ? error.message : "点击元素失败";
          pushTool({
            name: "browser_click",
            status: "error",
            summary: `点击失败：${msg}`,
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

      if (call.name === "browser_scroll" && browser) {
        const direction = call.arguments.direction === "up" ? "up" : "down";
        pushTool({
          name: "browser_scroll",
          status: "running",
          summary: direction === "up" ? "正在向上滚动文档" : "正在向下滚动文档",
        });
        try {
          if (!navigatedPublicPageInRun) {
            throw new MediaDriverFileError(
              "请先通过 browser_navigate 或 fetchDocUrl 打开公开接口文档页，再执行滚动操作",
            );
          }
          await ensureCdpConnected(browser);
          signal?.throwIfAborted();
          await browser.cdp.scroll({ direction });
          signal?.throwIfAborted();
          const snap = await browser.cdp.snapshot();
          await assertSafePublicUrl(snap.url, resolveHost);
          const rendered = formatBrowserSnapshot(snap);
          docContext = appendDocExcerpt(docContext, snap.url, rendered);
          pushTool({
            name: "browser_scroll",
            status: "success",
            summary: `已滚动并读取：${snap.title || snap.url}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: rendered,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg = error instanceof Error ? error.message : "滚动页面失败";
          pushTool({
            name: "browser_scroll",
            status: "error",
            summary: `滚动失败：${msg}`,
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

      if (call.name === "web_search" && webSearch) {
        const query =
          typeof call.arguments.query === "string" ? call.arguments.query : "";
        pushTool({
          name: "web_search",
          status: "running",
          summary: `正在联网搜索：${query}`,
        });
        try {
          const text = await webSearch(query);
          pushTool({
            name: "web_search",
            status: "success",
            summary: `搜索完成：${query}`,
          });
          messages.push({
            role: "toolResult",
            toolCallId: call.id,
            name: call.name,
            content: text,
          });
        } catch (error) {
          if (signal?.aborted) throw error;
          const msg = error instanceof Error ? error.message : "搜索失败";
          pushTool({
            name: "web_search",
            status: "error",
            summary: `搜索失败：${msg}`,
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
          pushTool({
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
          pushTool({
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
        pushTool({
          name: "submitDriver",
          status: "running",
          summary: "正在执行静态语法与 manifest 校验",
        });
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
          onEvent?.({
            type: "preview",
            generatedSource: rawSource,
            preview,
          });
          pushTool({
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
          if (signal?.aborted) throw error;
          const msg =
            error instanceof Error ? error.message : "驱动文件校验失败";
          pushTool({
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
    ...(docContext.trim() ? { docContext } : {}),
  };
}
