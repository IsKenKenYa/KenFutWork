import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  resolveGovernanceEnvOverrides,
} from "@kenfutwork/shared";
import { resolveEntryRoot } from "../../desktop/entry-root.js";
import { resolveBundledNodePath } from "../process-sandbox/runtime-paths.js";
import { MediaDriverRegistryError } from "./errors.js";
import { MediaDriverFileError } from "./preview.js";

const DEFAULT_EXECUTION_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.mediaDriverExecutionTimeoutMs;
const DEFAULT_HTTP_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.mediaDriverRequestTimeoutMs;
const DEFAULT_MAX_REQUESTS = AGENT_GOVERNANCE_DEFAULTS.mediaDriverMaxRequests;
const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES =
  AGENT_GOVERNANCE_DEFAULTS.mediaDriverMaxResponseBytes;
const SECRET_PLACEHOLDER_PATTERN = /\{\{secret:([a-zA-Z][a-zA-Z0-9_]*)\}\}/g;

export interface MediaDriverMaterialSource {
  id: string;
  kind: "image" | "video" | "audio";
  role: "reference" | "first-frame" | "last-frame" | "mask";
  source: string;
}

export interface ExecuteMediaDriverOptions {
  compiledCode: string;
  compiledDigest: string;
  approvedOrigins: readonly string[];
  connectionValues: Readonly<Record<string, string>>;
  connectionSecrets: Readonly<Record<string, string>>;
  credentialOrigins: readonly string[];
  materials?: readonly MediaDriverMaterialSource[];
  method: "prepareInputs" | "submit" | "query" | "cancel";
  arg: unknown;
  signal?: AbortSignal;
  timeoutMs?: number;
  requestTimeoutMs?: number;
  maxRequests?: number;
  maxResponseBytes?: number;
}

function sandboxError(
  code:
    | "media_driver_permissions"
    | "media_driver_storage_error"
    | "media_driver_invalid_file",
  message: string,
  statusCode: number,
): MediaDriverRegistryError | MediaDriverFileError {
  if (code === "media_driver_invalid_file") {
    return new MediaDriverFileError(message);
  }
  return new MediaDriverRegistryError(code, message, statusCode);
}

/**
 * 沙箱子进程的启动方式，规则与进程 helper 一致：
 * - Node 可执行文件：随包 runtime/node 优先，SEA 服务本体不能当 Node 用；
 * - worker 脚本：打包态在 `<资源根>/process-helper/sandbox-worker.mjs`（build-helper.mjs
 *   负责复制），源码态在本目录。打包后 import.meta.url 被替换成入口文件路径，
 *   `new URL(相对路径, import.meta.url)` 不再可用，所以按资源根定位。
 * 资源根与源码路径由调用处注入，便于单测。
 */
export function resolveMediaDriverSandbox(input: {
  resourceRoot: string;
  env: Record<string, string | undefined>;
  sourceWorkerPath?: string | null;
}): { nodePath: string; workerPath: string } {
  const nodePath = resolveBundledNodePath({
    resourceRoot: input.resourceRoot,
    env: input.env,
  });
  if (!nodePath)
    throw sandboxError(
      "media_driver_storage_error",
      "发布包缺少独立 Node runtime，不能启动媒体驱动沙箱。",
      503,
    );
  const packaged = join(
    input.resourceRoot,
    "process-helper",
    "sandbox-worker.mjs",
  );
  if (existsSync(packaged)) return { nodePath, workerPath: packaged };
  const source = input.sourceWorkerPath;
  if (source && existsSync(source)) return { nodePath, workerPath: source };
  throw sandboxError(
    "media_driver_storage_error",
    "媒体驱动沙箱脚本不存在，请重新安装应用。",
    503,
  );
}

/** 当前进程形态下的沙箱启动方式：源码环境取仓库根与本目录脚本，打包态取发布目录。 */
function currentMediaDriverSandbox() {
  const sourceFileUrl = import.meta.url.startsWith("file:")
    ? import.meta.url
    : null;
  return resolveMediaDriverSandbox({
    resourceRoot: resolveEntryRoot({
      // 打包后 import.meta.url 是入口文件路径；源码环境要先换算到入口 server.ts 再上溯。
      entryFileUrl: sourceFileUrl
        ? new URL("../../server.ts", sourceFileUrl).href
        : import.meta.url,
      execPath: process.execPath,
    }),
    env: process.env,
    sourceWorkerPath: sourceFileUrl
      ? fileURLToPath(new URL("./sandbox-worker.mjs", sourceFileUrl))
      : null,
  });
}

function isRedirectStatus(status: number): boolean {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  );
}

function containsSecretValue(
  text: string,
  secrets: Readonly<Record<string, string>>,
): boolean {
  for (const secret of Object.values(secrets)) {
    if (secret && secret.length >= 4 && text.includes(secret)) return true;
  }
  return false;
}

function resolveSecretPlaceholders(
  text: string,
  origin: string,
  credentialOrigins: ReadonlySet<string>,
  secrets: Readonly<Record<string, string>>,
): { value: string; usedSecrets: boolean } {
  let usedSecrets = false;
  const resolved = text.replace(
    SECRET_PLACEHOLDER_PATTERN,
    (_full, key: string) => {
      usedSecrets = true;
      if (!credentialOrigins.has(origin)) {
        throw sandboxError(
          "media_driver_permissions",
          `凭据仅可用于已授权地址（credentialOrigins），拒绝向 ${origin} 发送密钥 ${key}。`,
          403,
        );
      }
      const secret = Object.hasOwn(secrets, key) ? secrets[key] : undefined;
      if (secret === undefined) {
        throw sandboxError(
          "media_driver_permissions",
          `媒体驱动引用了未配置的密钥字段 ${key}。`,
          400,
        );
      }
      return secret;
    },
  );
  if (
    !credentialOrigins.has(origin) &&
    containsSecretValue(resolved, secrets)
  ) {
    throw sandboxError(
      "media_driver_permissions",
      `拒绝向未获凭据授权的地址（credentialOrigins）${origin} 发送密钥内容。`,
      403,
    );
  }
  return { value: resolved, usedSecrets };
}

function stripCredentialHeaders(headers: Headers): Headers {
  const next = new Headers(headers);
  for (const name of [
    "authorization",
    "proxy-authorization",
    "cookie",
    "x-api-key",
    "api-key",
  ]) {
    next.delete(name);
  }
  return next;
}

async function performHostProxiedRequest(
  rawUrl: string,
  init: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    auth?: { key: string; header?: string; prefix?: string };
    timeoutMs?: number;
  },
  options: {
    approvedOrigins: ReadonlySet<string>;
    credentialOrigins: ReadonlySet<string>;
    secrets: Readonly<Record<string, string>>;
    requestTimeoutMs?: number;
    maxResponseBytes?: number;
    signal?: AbortSignal;
  },
) {
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw sandboxError(
      "media_driver_permissions",
      `媒体驱动请求 URL 无效：${rawUrl}`,
      400,
    );
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw sandboxError(
      "media_driver_permissions",
      `媒体驱动仅支持 HTTP/HTTPS 协议，拒绝 ${parsedUrl.protocol}`,
      403,
    );
  }
  if (!options.approvedOrigins.has(parsedUrl.origin)) {
    throw sandboxError(
      "media_driver_permissions",
      `请求地址 ${parsedUrl.origin} 未在已确认的访问白名单内。`,
      403,
    );
  }

  const initialOrigin = parsedUrl.origin;
  const urlResolved = resolveSecretPlaceholders(
    parsedUrl.toString(),
    initialOrigin,
    options.credentialOrigins,
    options.secrets,
  );
  let headers = new Headers();
  for (const [key, val] of Object.entries(init.headers ?? {})) {
    const resolved = resolveSecretPlaceholders(
      String(val),
      initialOrigin,
      options.credentialOrigins,
      options.secrets,
    );
    headers.set(key, resolved.value);
  }

  if (init.auth?.key) {
    if (!options.credentialOrigins.has(initialOrigin)) {
      throw sandboxError(
        "media_driver_permissions",
        `凭据仅可用于已授权地址（credentialOrigins），拒绝向 ${initialOrigin} 附加认证头。`,
        403,
      );
    }
    const secret = Object.hasOwn(options.secrets, init.auth.key)
      ? options.secrets[init.auth.key]
      : undefined;
    if (secret === undefined) {
      throw sandboxError(
        "media_driver_permissions",
        `媒体驱动引用了未配置的密钥字段 ${init.auth.key}。`,
        400,
      );
    }
    const headerName = init.auth.header?.trim() || "Authorization";
    const prefix = init.auth.prefix ?? "Bearer ";
    headers.set(headerName, `${prefix}${secret}`);
  }

  let body =
    typeof init.body === "string"
      ? resolveSecretPlaceholders(
          init.body,
          initialOrigin,
          options.credentialOrigins,
          options.secrets,
        ).value
      : undefined;

  let currentUrl = new URL(urlResolved.value);
  let method = (init.method ?? "GET").toUpperCase();
  const envOverrides = resolveGovernanceEnvOverrides(process.env);
  const defaultHttpTimeoutMs =
    options.requestTimeoutMs ??
    envOverrides.mediaDriverRequestTimeoutMs ??
    DEFAULT_HTTP_TIMEOUT_MS;
  const maxResponseBytes =
    options.maxResponseBytes ??
    envOverrides.mediaDriverMaxResponseBytes ??
    MAX_RESPONSE_BYTES;
  const timeout = AbortSignal.timeout(
    Math.min(Math.max(1_000, init.timeoutMs ?? defaultHttpTimeoutMs), 120_000),
  );
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(currentUrl.toString(), {
      method,
      headers,
      ...(body !== undefined && method !== "GET" && method !== "HEAD"
        ? { body }
        : {}),
      redirect: "manual",
      signal: combinedSignal,
    });

    if (isRedirectStatus(res.status)) {
      const location = res.headers.get("location");
      if (!location) {
        throw sandboxError(
          "media_driver_permissions",
          "上游重定向缺少 location 头。",
          502,
        );
      }
      if (hop === MAX_REDIRECTS) {
        throw sandboxError(
          "media_driver_permissions",
          "媒体驱动请求重定向次数过多。",
          502,
        );
      }
      const nextUrl = new URL(location, currentUrl);
      if (!options.approvedOrigins.has(nextUrl.origin)) {
        throw sandboxError(
          "media_driver_permissions",
          `重定向目标 ${nextUrl.origin} 未获得驱动权限确认，已拦截。`,
          403,
        );
      }
      if (
        nextUrl.origin !== currentUrl.origin &&
        !options.credentialOrigins.has(nextUrl.origin)
      ) {
        headers = stripCredentialHeaders(headers);
      }
      if (
        res.status === 303 ||
        ((res.status === 301 || res.status === 302) && method === "POST")
      ) {
        method = "GET";
        body = undefined;
      }
      currentUrl = nextUrl;
      continue;
    }

    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxResponseBytes) {
      throw sandboxError(
        "media_driver_invalid_file",
        `媒体驱动 HTTP 响应体超过 ${maxResponseBytes} 字节上限。`,
        502,
      );
    }
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders,
      bodyBase64: buf.toString("base64"),
    };
  }

  throw sandboxError("media_driver_permissions", "媒体驱动重定向超限。", 502);
}

async function resolveMaterialBytes(
  material: MediaDriverMaterialSource,
  signal?: AbortSignal,
) {
  if (material.source.startsWith("data:")) {
    const comma = material.source.indexOf(",");
    const match = /^data:([^;,]+);base64$/i.exec(
      material.source.slice(0, comma),
    );
    if (!match) {
      throw sandboxError(
        "media_driver_invalid_file",
        "输入素材 data URL 格式无效。",
        400,
      );
    }
    const mimeType = match[1] ?? "application/octet-stream";
    const base64 = material.source.slice(comma + 1);
    return {
      id: material.id,
      kind: material.kind,
      role: material.role,
      mimeType,
      base64,
      dataUrl: material.source,
    };
  }
  if (/^https?:\/\//i.test(material.source)) {
    const res = await fetch(material.source, {
      ...(signal ? { signal } : {}),
      redirect: "error",
    });
    if (!res.ok) {
      throw sandboxError(
        "media_driver_invalid_file",
        `宿主读取输入素材失败（HTTP ${res.status}）。`,
        502,
      );
    }
    const mimeType =
      res.headers.get("content-type")?.split(";")[0]?.trim() ||
      "application/octet-stream";
    const base64 = Buffer.from(await res.arrayBuffer()).toString("base64");
    return {
      id: material.id,
      kind: material.kind,
      role: material.role,
      mimeType,
      base64,
      dataUrl: `data:${mimeType};base64,${base64}`,
    };
  }
  throw sandboxError(
    "media_driver_permissions",
    "媒体驱动仅允许读取宿主签发的素材引用。",
    403,
  );
}

/**
 * 在受限独立 Node 子进程中执行已编译的媒体驱动函数；
 * 子进程断网且无文件系统访问权限，所有 HTTP 请求与素材读取经宿主校验代理。
 */
export async function executeMediaDriverMethod<T = unknown>(
  options: ExecuteMediaDriverOptions,
): Promise<T> {
  const digest = createHash("sha256")
    .update(options.compiledCode, "utf8")
    .digest("hex");
  if (digest !== options.compiledDigest) {
    throw sandboxError(
      "media_driver_storage_error",
      "供应商编译产物摘要校验失败，拒绝执行。",
      503,
    );
  }

  const approvedOrigins = new Set(options.approvedOrigins);
  const credentialOrigins = new Set(options.credentialOrigins);
  const materialById = new Map(
    (options.materials ?? []).map((item) => [item.id, item]),
  );

  const sandboxNodeEnv =
    process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test"
      ? process.env.NODE_ENV
      : "production";

  const { nodePath, workerPath } = currentMediaDriverSandbox();
  const child = spawn(
    nodePath,
    ["--permission", `--allow-fs-read=${workerPath}`, workerPath],
    {
      env: { NODE_ENV: sandboxNodeEnv },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );

  const envOverrides = resolveGovernanceEnvOverrides(process.env);
  const timeoutMs =
    options.timeoutMs ??
    envOverrides.mediaDriverExecutionTimeoutMs ??
    DEFAULT_EXECUTION_TIMEOUT_MS;
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    if (stderr.length < 4096) stderr += String(chunk);
  });

  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      let invokeStarted = false;
      let requestCount = 0;
      const maxRequests =
        options.maxRequests ??
        envOverrides.mediaDriverMaxRequests ??
        DEFAULT_MAX_REQUESTS;
      const callId = "call-1";

      const finish = (err?: unknown, value?: T) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
        if (err !== undefined) reject(err);
        else resolve(value as T);
      };

      const onAbort = () => {
        child.kill("SIGKILL");
        finish(
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : new Error("媒体驱动执行已取消。"),
        );
      };
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(new Error(`媒体驱动执行超时（>${timeoutMs}ms）。`));
      }, timeoutMs);

      child.on("error", (error) => {
        finish(
          sandboxError(
            "media_driver_storage_error",
            `媒体驱动沙箱不可用，拒绝执行：${error.message}`,
            503,
          ),
        );
      });

      child.on("exit", (code, signal) => {
        if (!settled) {
          finish(
            new Error(
              `媒体驱动沙箱异常退出（code=${code ?? "null"}, signal=${signal ?? "none"}）${stderr ? `: ${stderr.trim()}` : ""}`,
            ),
          );
        }
      });

      child.on("message", async (msg: Record<string, unknown>) => {
        if (!msg || typeof msg !== "object") return;

        if (msg.type === "init_ok" && !invokeStarted) {
          invokeStarted = true;
          child.send({
            type: "invoke",
            callId,
            method: options.method,
            arg: options.arg,
          });
          return;
        }

        if (msg.type === "init_error") {
          finish(
            sandboxError(
              "media_driver_invalid_file",
              `媒体驱动加载失败：${String(msg.message ?? "未知错误")}`,
              500,
            ),
          );
          return;
        }

        if (msg.type === "host_request") {
          const requestId = String(msg.requestId ?? "");
          requestCount += 1;
          if (requestCount > maxRequests) {
            if (!settled) {
              child.send({
                type: "rpc_response",
                requestId,
                ok: false,
                error: {
                  code: "media_driver_permissions",
                  message: `媒体驱动单次执行请求次数超过上限（${maxRequests}）。`,
                  status: 429,
                },
              });
            }
            return;
          }
          try {
            const result = await performHostProxiedRequest(
              String(msg.url ?? ""),
              (msg.init ?? {}) as Parameters<
                typeof performHostProxiedRequest
              >[1],
              {
                approvedOrigins,
                credentialOrigins,
                secrets: options.connectionSecrets,
                ...(options.requestTimeoutMs !== undefined
                  ? { requestTimeoutMs: options.requestTimeoutMs }
                  : {}),
                ...(options.maxResponseBytes !== undefined
                  ? { maxResponseBytes: options.maxResponseBytes }
                  : {}),
                ...(options.signal ? { signal: options.signal } : {}),
              },
            );
            if (!settled) {
              child.send({ type: "rpc_response", requestId, ok: true, result });
            }
          } catch (error) {
            if (!settled) {
              child.send({
                type: "rpc_response",
                requestId,
                ok: false,
                error: {
                  code:
                    (error as { code?: string })?.code ??
                    "media_driver_permissions",
                  message:
                    error instanceof Error ? error.message : String(error),
                  status: (error as { statusCode?: number })?.statusCode,
                },
              });
            }
          }
          return;
        }

        if (msg.type === "read_material") {
          const requestId = String(msg.requestId ?? "");
          const materialId = String(msg.materialId ?? "");
          const material = materialById.get(materialId);
          if (!material) {
            if (!settled) {
              child.send({
                type: "rpc_response",
                requestId,
                ok: false,
                error: {
                  code: "media_driver_permissions",
                  message: `未授权访问输入素材 ${materialId}。`,
                  status: 403,
                },
              });
            }
            return;
          }
          try {
            const result = await resolveMaterialBytes(material, options.signal);
            if (!settled) {
              child.send({ type: "rpc_response", requestId, ok: true, result });
            }
          } catch (error) {
            if (!settled) {
              child.send({
                type: "rpc_response",
                requestId,
                ok: false,
                error: {
                  code:
                    (error as { code?: string })?.code ??
                    "media_driver_invalid_file",
                  message:
                    error instanceof Error ? error.message : String(error),
                },
              });
            }
          }
          return;
        }

        if (msg.type === "invoke_result" && msg.callId === callId) {
          if (msg.ok) {
            finish(undefined, msg.value as T);
          } else {
            const errObj = (msg.error ?? {}) as {
              code?: string;
              message?: string;
              status?: number;
            };
            const err = new Error(errObj.message ?? "媒体驱动调用失败。");
            (err as Error & { code?: string; statusCode?: number }).code =
              errObj.code ?? "driver_execution_error";
            if (errObj.status) {
              (err as Error & { statusCode?: number }).statusCode =
                errObj.status;
            }
            finish(err);
          }
        }
      });

      child.send({
        type: "init",
        compiledCode: options.compiledCode,
        connectionValues: options.connectionValues,
        secretKeys: Object.keys(options.connectionSecrets),
      });
    });
  } finally {
    if (!child.killed) {
      child.kill("SIGKILL");
    }
  }
}
