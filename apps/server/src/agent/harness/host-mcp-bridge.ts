import { createHash, randomUUID } from "node:crypto";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import type { AgentProviderContext } from "../provider-contract.js";

/**
 * 通用 Run 级回环 MCP 工具桥。
 *
 * 为所有外部 CLI Agent（Pi RPC、Claude Code、Codex、OpenCode、DeepSeek Harness、
 * Command Code、Qoder、Antigravity 等）提供统一的宿主工具入口：
 * - `POST /mcp`：标准 MCP Streamable HTTP（JSON-RPC 2.0：`initialize`、`notifications/initialized`、
 *   `tools/list`、`tools/call`、`ping`），携带单次 Run 随机密钥校验；
 * - `POST /tool`：轻量直调端点（供 `pi-rpc.ts` 扩展与 stdio 代理脚本共用）。
 *
 * 所有工具调用一律转回 `context.tools.execute(name, args, toolCallId)`，
 * 由 KenFutWork 宿主持有真实 Task、LocalActor、授权代际、审批门禁与工具回执。
 */

export interface HostMcpToolCatalogItem {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface HostMcpBridgeOptions {
  context: AgentProviderContext;
  tools?: readonly HostMcpToolCatalogItem[];
  timeoutMs?: number;
  serverName?: string;
}

export interface HostMcpBridge {
  /** Streamable HTTP MCP 端点 URL（`http://127.0.0.1:<port>/mcp`）。 */
  mcpUrl: string;
  /** 轻量直调端点 URL（`http://127.0.0.1:<port>/tool`）。 */
  toolUrl: string;
  /** 单次 Run 随机生成的请求密钥。 */
  secret: string;
  /** 监听端口，供沙箱回环放行与 NO_PROXY 注入。 */
  port: number;
  /** 当前暴露给子进程的宿主工具目录快照。 */
  tools: readonly HostMcpToolCatalogItem[];
  /** 已进入宿主工具执行的调用次数（用于判定外部续聊失败前是否已产生真实副作用）。 */
  getInvocationCount(): number;
  /** 当前仍在执行中的宿主工具调用数（用于长耗时工具/审批等待期间续期外部 CLI 超时）。 */
  getInFlightCount(): number;
  /** 关闭 HTTP 服务器（幂等）。 */
  close(): Promise<void>;
}

/** 归一化工具参数为标准 MCP `inputSchema`：移除顶层 `$schema`，确保 `type: "object"` 与 `properties`。 */
export function normalizeMcpInputSchema(
  parameters: Record<string, unknown>,
): Record<string, unknown> {
  const cloned = structuredClone(parameters);
  delete cloned.$schema;
  if (cloned.type !== "object") {
    cloned.type = "object";
  }
  if (
    !cloned.properties ||
    typeof cloned.properties !== "object" ||
    Array.isArray(cloned.properties)
  ) {
    cloned.properties = {};
  }
  return cloned;
}

export const HOST_MCP_SECRET_HEADER = "x-kenfutwork-harness";

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: string | number | null;
  method?: unknown;
  params?: unknown;
}

function readJsonBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function isAuthorized(request: IncomingMessage, secret: string): boolean {
  const headerSecret = request.headers[HOST_MCP_SECRET_HEADER];
  if (typeof headerSecret === "string" && headerSecret === secret) return true;
  const auth = request.headers.authorization;
  if (typeof auth === "string" && auth === `Bearer ${secret}`) return true;
  return false;
}

function sendJson(
  response: ServerResponse,
  status: number,
  payload: unknown,
): void {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(body);
}

export type McpContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

function parseImageBlock(
  item: Record<string, unknown>,
): { type: "image"; data: string; mimeType: string } | null {
  if (item.type === "image" && typeof item.data === "string" && item.data) {
    const mime =
      typeof item.mimeType === "string" && item.mimeType.trim()
        ? item.mimeType.trim()
        : typeof item.mime_type === "string" && item.mime_type.trim()
          ? item.mime_type.trim()
          : "image/png";
    return { type: "image", data: item.data, mimeType: mime };
  }
  if (item.type === "image_url") {
    const rawUrl =
      typeof item.image_url === "string"
        ? item.image_url
        : item.image_url &&
            typeof item.image_url === "object" &&
            typeof (item.image_url as { url?: unknown }).url === "string"
          ? (item.image_url as { url: string }).url
          : "";
    const match = /^data:([^;,]+)(?:;[^,]*)?;base64,(.+)$/su.exec(rawUrl);
    if (match?.[1] && match[2]) {
      return {
        type: "image",
        mimeType: match[1].trim(),
        data: match[2].replace(/\s+/gu, ""),
      };
    }
  }
  return null;
}

export function extractBlocksFromArray(entries: unknown[]): McpContentBlock[] {
  const blocks: McpContentBlock[] = [];
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (rec.type === "text" && typeof rec.text === "string") {
      blocks.push({ type: "text", text: rec.text });
      continue;
    }
    const image = parseImageBlock(rec);
    if (image) blocks.push(image);
  }
  return blocks;
}

function contentBlocksFromResult(result: unknown): McpContentBlock[] {
  if (result && typeof result === "object") {
    const record = result as {
      modelContent?: unknown;
      canonicalOutput?: unknown;
      content?: unknown;
    };
    if (Array.isArray(record.modelContent)) {
      const blocks = extractBlocksFromArray(record.modelContent);
      if (blocks.length > 0) return blocks;
    }
    if (Array.isArray(record.content)) {
      const blocks = extractBlocksFromArray(record.content);
      if (blocks.length > 0) return blocks;
    }
    if (record.canonicalOutput !== undefined) {
      return [{ type: "text", text: JSON.stringify(record.canonicalOutput) }];
    }
  }
  return [
    {
      type: "text",
      text: typeof result === "string" ? result : JSON.stringify(result ?? {}),
    },
  ];
}

async function executeWithTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  toolName: string,
): Promise<T> {
  if (!(timeoutMs > 0)) return work;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(`宿主工具 ${toolName} 执行超时（>${timeoutMs}ms）。`),
            ),
          timeoutMs,
        );
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function startHostMcpBridge(
  options: HostMcpBridgeOptions,
): Promise<HostMcpBridge> {
  const secret = randomUUID();
  const tools: readonly HostMcpToolCatalogItem[] = (
    options.tools ?? options.context.tools.catalog
  ).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: structuredClone(tool.parameters),
  }));
  const toolNames = new Set(tools.map((tool) => tool.name));
  const timeoutMs =
    options.timeoutMs ??
    options.context.limits?.executeTimeoutMs ??
    AGENT_GOVERNANCE_DEFAULTS.hostMcpBridgeTimeoutMs;
  const serverName = options.serverName ?? "kenfutwork-host";
  let invocationCount = 0;
  let inFlightCount = 0;

  const invokeHostTool = async (
    name: string,
    args: Record<string, unknown>,
    toolCallId: string,
  ): Promise<unknown> => {
    if (!toolNames.has(name)) {
      throw new Error(`工具不属于当前 Harness 目录：${name}`);
    }
    invocationCount += 1;
    inFlightCount += 1;
    try {
      return await executeWithTimeout(
        options.context.tools.execute(name, args, toolCallId),
        timeoutMs,
        name,
      );
    } finally {
      inFlightCount = Math.max(0, inFlightCount - 1);
    }
  };

  const handleMcpRpc = async (
    rpc: JsonRpcRequest,
  ): Promise<Record<string, unknown> | null> => {
    const id = rpc.id === undefined ? undefined : rpc.id;
    const method = typeof rpc.method === "string" ? rpc.method : "";
    if (!method) {
      return id === undefined
        ? null
        : {
            jsonrpc: "2.0",
            id,
            error: { code: -32600, message: "无效的 JSON-RPC 请求。" },
          };
    }
    // 通知（无 id）不回传响应体。
    if (id === undefined && method.startsWith("notifications/")) return null;

    if (method === "initialize") {
      const requested =
        rpc.params && typeof rpc.params === "object"
          ? (rpc.params as { protocolVersion?: unknown }).protocolVersion
          : undefined;
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          protocolVersion:
            typeof requested === "string" && requested.trim()
              ? requested
              : "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: "1.0.0" },
        },
      };
    }

    if (method === "ping") {
      return { jsonrpc: "2.0", id: id ?? null, result: {} };
    }

    if (method === "resources/list") {
      return { jsonrpc: "2.0", id: id ?? null, result: { resources: [] } };
    }

    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id: id ?? null, result: { prompts: [] } };
    }

    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: id ?? null,
        result: {
          tools: tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: normalizeMcpInputSchema(tool.parameters),
          })),
        },
      };
    }

    if (method === "tools/call") {
      const params =
        rpc.params && typeof rpc.params === "object"
          ? (rpc.params as { name?: unknown; arguments?: unknown })
          : {};
      const name = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments &&
        typeof params.arguments === "object" &&
        !Array.isArray(params.arguments)
          ? (params.arguments as Record<string, unknown>)
          : {};
      if (!name) {
        return {
          jsonrpc: "2.0",
          id: id ?? null,
          error: { code: -32602, message: "tools/call 缺少工具名 name。" },
        };
      }
      const toolCallId = `host-mcp-${randomUUID()}`;
      try {
        const result = await invokeHostTool(name, args, toolCallId);
        return {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            content: contentBlocksFromResult(result),
            isError: false,
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          jsonrpc: "2.0",
          id: id ?? null,
          result: {
            content: [{ type: "text", text: message }],
            isError: true,
          },
        };
      }
    }

    return id === undefined
      ? null
      : {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `不支持的 MCP 方法：${method}` },
        };
  };

  const server: Server = createServer(async (request, response) => {
    const pathname = (request.url ?? "/").split("?")[0];
    if (!isAuthorized(request, secret)) {
      sendJson(response, 403, { ok: false, error: "工具桥密钥校验失败。" });
      return;
    }
    if (request.method === "DELETE" && pathname === "/mcp") {
      response.writeHead(204).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }

    if (pathname === "/tool") {
      let body = "";
      try {
        body = await readJsonBody(request);
        const parsed = JSON.parse(body) as {
          name?: unknown;
          args?: unknown;
          toolCallId?: unknown;
        };
        if (
          typeof parsed.name !== "string" ||
          !parsed.args ||
          typeof parsed.args !== "object" ||
          Array.isArray(parsed.args) ||
          typeof parsed.toolCallId !== "string"
        ) {
          throw new Error("工具调用参数不合法。");
        }
        const result = await invokeHostTool(
          parsed.name,
          parsed.args as Record<string, unknown>,
          parsed.toolCallId,
        );
        sendJson(response, 200, { ok: true, result });
      } catch (error) {
        sendJson(response, 200, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }

    if (pathname === "/mcp") {
      try {
        const raw = await readJsonBody(request);
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const replies: Record<string, unknown>[] = [];
          for (const entry of parsed) {
            if (!entry || typeof entry !== "object") continue;
            const reply = await handleMcpRpc(entry as JsonRpcRequest);
            if (reply) replies.push(reply);
          }
          if (replies.length === 0) {
            response.writeHead(202).end();
            return;
          }
          sendJson(response, 200, replies);
          return;
        }
        if (!parsed || typeof parsed !== "object") {
          sendJson(response, 400, {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "JSON 请求体无效。" },
          });
          return;
        }
        const reply = await handleMcpRpc(parsed as JsonRpcRequest);
        if (!reply) {
          response.writeHead(202).end();
          return;
        }
        sendJson(response, 200, reply);
      } catch (error) {
        sendJson(response, 400, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32700,
            message: error instanceof Error ? error.message : "请求解析失败。",
          },
        });
      }
      return;
    }

    response.writeHead(404).end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  let closed = false;

  return {
    mcpUrl: `${base}/mcp`,
    toolUrl: `${base}/tool`,
    secret,
    port: address.port,
    tools,
    getInvocationCount: () => invocationCount,
    getInFlightCount: () => inFlightCount,
    async close() {
      if (closed) return;
      closed = true;
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
        setTimeout(
          resolve,
          AGENT_GOVERNANCE_DEFAULTS.processKillGraceMs,
        ).unref();
      });
    },
  };
}

/**
 * 为仅支持 stdio MCP 的 CLI 生成最小转发脚本源码：
 * 从环境变量读取 `KENFUTWORK_HOST_MCP_URL` 与 `KENFUTWORK_HOST_MCP_SECRET`，
 * 把换行分隔的 JSON-RPC 2.0 请求转发给本机回环 `/mcp`。
 */
export function hostMcpStdioProxySource(): string {
  return `// 由 KenFutWork host-mcp-bridge 自动生成；仅转发回环 MCP，不保存任何状态。
import { StringDecoder } from "node:string_decoder";

const url = process.env.KENFUTWORK_HOST_MCP_URL;
const secret = process.env.KENFUTWORK_HOST_MCP_SECRET;
if (!url || !secret) {
  process.stderr.write("缺少回环 MCP 工具桥地址或密钥。\\n");
  process.exit(1);
}

const decoder = new StringDecoder("utf8");
let buffer = "";
let queue = Promise.resolve();

async function forward(line) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-kenfutwork-harness": secret,
    },
    body: line,
  });
  if (response.status === 202 || response.status === 204) return;
  const text = await response.text();
  if (text.trim()) process.stdout.write(text.trim() + "\\n");
}

process.stdin.on("data", (chunk) => {
  buffer += decoder.write(chunk);
  let nl = buffer.indexOf("\\n");
  while (nl >= 0) {
    const line = buffer.slice(0, nl).replace(/\\r$/u, "").trim();
    buffer = buffer.slice(nl + 1);
    if (line) {
      queue = queue.then(() => forward(line)).catch((error) => {
        process.stderr.write(String(error?.message || error) + "\\n");
      });
    }
    nl = buffer.indexOf("\\n");
  }
});

process.stdin.on("end", () => {
  buffer += decoder.end();
  const tail = buffer.trim();
  if (tail) {
    queue = queue.then(() => forward(tail)).catch(() => {});
  }
  queue.finally(() => process.exit(0));
});
`;
}

/** 合并回环地址进 NO_PROXY / no_proxy，避免系统代理截走本机工具桥请求。 */
export function withLoopbackNoProxy(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const loopback = ["127.0.0.1", "localhost", "::1"];
  const existing = [env.NO_PROXY, env.no_proxy]
    .flatMap((value) => (value ?? "").split(","))
    .map((entry) => entry.trim())
    .filter(Boolean);
  const merged = [...new Set([...existing, ...loopback])].join(",");
  return { ...env, NO_PROXY: merged, no_proxy: merged };
}

/**
 * 外部 CLI 原生会话续聊句柄缓存（仅进程内有界保存，用于保留原厂上下文与 Prompt Cache）。
 * 当工作目录、认证模式、上下文指纹（系统提示/模型/权限档位）或历史分支长度回退时自动失效，避免旧上下文污染。
 */
export interface ExternalSessionBinding {
  externalSessionId: string;
  cwd: string;
  authMode: string;
  contextFingerprint?: string;
  syncedHostMessages: number;
}

export function buildExternalSessionFingerprint(input: {
  systemPrompt: string;
  model?: string | undefined;
  sandboxMode?: string | undefined;
  planEnabled?: boolean | undefined;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.systemPrompt,
        input.model ?? "",
        input.sandboxMode ?? "",
        Boolean(input.planEnabled),
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

const MAX_EXTERNAL_SESSION_BINDINGS = 256;
const externalSessionBindings = new Map<string, ExternalSessionBinding>();

function externalSessionKey(
  context: Pick<
    AgentProviderContext,
    "instanceId" | "conversationId" | "threadId"
  >,
  driverId: string,
): string {
  return JSON.stringify([
    context.instanceId ?? "",
    context.conversationId,
    context.threadId ?? "",
    driverId,
  ]);
}

export function readExternalSessionBinding(
  context: Pick<
    AgentProviderContext,
    "instanceId" | "conversationId" | "threadId"
  >,
  driverId: string,
  expected: {
    cwd: string;
    authMode: string;
    contextFingerprint?: string;
    currentHostMessages: number;
  },
): ExternalSessionBinding | undefined {
  const key = externalSessionKey(context, driverId);
  const binding = externalSessionBindings.get(key);
  if (!binding) return undefined;
  if (
    binding.cwd !== expected.cwd ||
    binding.authMode !== expected.authMode ||
    (expected.contextFingerprint !== undefined &&
      binding.contextFingerprint !== expected.contextFingerprint) ||
    expected.currentHostMessages < binding.syncedHostMessages
  ) {
    externalSessionBindings.delete(key);
    return undefined;
  }
  return binding;
}

export function saveExternalSessionBinding(
  context: Pick<
    AgentProviderContext,
    "instanceId" | "conversationId" | "threadId"
  >,
  driverId: string,
  binding: ExternalSessionBinding,
): void {
  const key = externalSessionKey(context, driverId);
  externalSessionBindings.delete(key);
  externalSessionBindings.set(key, binding);
  if (externalSessionBindings.size > MAX_EXTERNAL_SESSION_BINDINGS) {
    const oldest = externalSessionBindings.keys().next().value;
    if (oldest !== undefined) externalSessionBindings.delete(oldest);
  }
}

export function clearExternalSessionBinding(
  context: Pick<
    AgentProviderContext,
    "instanceId" | "conversationId" | "threadId"
  >,
  driverId: string,
): void {
  externalSessionBindings.delete(externalSessionKey(context, driverId));
}

export function clearAllExternalSessionBindings(): void {
  externalSessionBindings.clear();
}
