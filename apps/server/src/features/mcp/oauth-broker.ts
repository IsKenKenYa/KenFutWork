import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { redactSecrets } from "../../utils/redact-secrets.js";

/**
 * MCP OAuth 2.0 Authorization Code + PKCE（S256）授权流底座。
 *
 * 事实链：MCP 远程服务器用 OAuth 保护时，客户端先取受保护资源元数据
 * （`/.well-known/oauth-protected-resource`）找授权服务器，再取
 * `/.well-known/oauth-authorization-server` 的端点；用户在本机浏览器完成授权，
 * 回调只带 `state` 与 `code`，令牌交换必须带 PKCE `code_verifier`。
 *
 * 三条硬约束：
 * - 凭据不进入日志、事件、工具参数：错误信息只透出上游 `error` /
 *   `error_description`，令牌值一律不出现在消息里；
 * - `state` 一次性、限时、绑定 `redirect_uri` 与 PKCE verifier，重放即拒绝；
 * - 本地存储加密：AES-256-GCM，密钥文件与令牌文件同目录，权限 0600。
 */

export interface McpOAuthServerEndpoints {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  /** 授权服务器声明的 scopes（可空）。 */
  scopes?: readonly string[];
}

export interface McpOAuthAuthorizationRequest {
  /** 受保护的 MCP 端点（同时作为 RFC 8707 的 `resource`）。 */
  serverUrl: string;
  /** 本机回环回调地址（浏览器授权后跳回这里）。 */
  redirectUri: string;
  /** 已知的授权服务器端点；缺省时按 well-known 发现。 */
  endpoints?: McpOAuthServerEndpoints | undefined;
  /** 已知客户端标识；缺省时沿用环境或静态客户端（不做动态注册）。 */
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  scopes?: readonly string[] | undefined;
}

export interface McpOAuthPendingAuthorization {
  state: string;
  authorizationUrl: string;
  expiresAt: number;
}

export interface McpOAuthTokenSet {
  serverUrl: string;
  tokenType: string;
  /** 令牌绝对过期时间（毫秒）；null 表示上游没有给 `expires_in`。 */
  expiresAt: number | null;
  scope: string | null;
}

export interface McpOAuthStatus {
  authorized: boolean;
  expiresAt: number | null;
  scope: string | null;
}

export interface McpOAuthBroker {
  /** 第一步：生成 state/PKCE 并返回浏览器要打开的授权地址。 */
  begin(
    request: McpOAuthAuthorizationRequest,
  ): Promise<McpOAuthPendingAuthorization>;
  /** 第二步：校验回调 state，用 code + verifier 交换令牌并加密持久化。 */
  complete(input: {
    state: string;
    code?: string;
    error?: string;
  }): Promise<McpOAuthTokenSet>;
  /** 授权头（可供 HTTP MCP 连接使用）；没有可用授权或刷新失败时返回 null。 */
  authorizationHeader(serverUrl: string): Promise<string | null>;
  /** 本地令牌状态（不含令牌值）。 */
  status(serverUrl: string): Promise<McpOAuthStatus>;
  /** 主动断开：删除本地令牌。 */
  disconnect(serverUrl: string): Promise<void>;
}

export class McpOAuthError extends Error {
  constructor(
    message: string,
    readonly code:
      | "invalid_request"
      | "unsupported_server"
      | "discovery_failed"
      | "state_not_found"
      | "authorization_denied"
      | "token_exchange_failed"
      | "token_store_failed",
  ) {
    super(message);
    this.name = "McpOAuthError";
  }
}

/**
 * 待完成授权与令牌保留时长。这两项是此授权流的协议边界
 * （state 有效期、刷新预留缓冲），不随业务量变化，暂不进全局治理表。
 */
const STATE_TTL_MS = 10 * 60_000;
/** 剩余寿命低于该值时先刷新，避免请求正好卡在过期瞬间。 */
const EXPIRY_REFRESH_BUFFER_MS = 60_000;
/** 单次对上游的等待上限：授权服务器不可达时不无限挂起。 */
const UPSTREAM_TIMEOUT_MS = 15_000;

interface PendingAuthorization {
  state: string;
  verifier: string;
  redirectUri: string;
  serverUrl: string;
  clientId: string;
  clientSecret: string | null;
  tokenEndpoint: string;
  expiresAt: number;
}

interface StoredTokens {
  serverUrl: string;
  accessToken: string;
  refreshToken: string | null;
  tokenType: string;
  expiresAt: number | null;
  scope: string | null;
  clientId: string;
  clientSecret: string | null;
  tokenEndpoint: string;
}

function base64url(value: Buffer): string {
  return value.toString("base64url");
}

/** PKCE：随机 verifier 与 S256 challenge。 */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

function assertHttpUrl(value: string, label: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpOAuthError(`${label}不是合法 URL。`, "invalid_request");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new McpOAuthError(
      `${label}只支持 http 或 https 地址。`,
      "unsupported_server",
    );
  return url;
}

/** 服务器密钥：按 URL 哈希命名，避免把地址写进文件名的同时保持可定位。 */
function tokenFileName(serverUrl: string): string {
  const digest = createHash("sha256").update(serverUrl).digest("hex");
  return `${digest.slice(0, 32)}.json`;
}

/** 文件系统错误码：`ENOENT` 首启判定与 `EEXIST` 并发创建判定都靠它。 */
function fileErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object" || !("code" in error))
    return undefined;
  return typeof error.code === "string" ? error.code : undefined;
}

/** 本地对称密钥：首次使用时生成，权限 0600，与令牌文件分开保存。 */
async function loadStorageKey(dir: string): Promise<Buffer> {
  const keyPath = path.join(dir, "oauth-key");
  const readExisting = async (): Promise<Buffer | null> => {
    let existing: string;
    try {
      existing = await readFile(keyPath, "utf8");
    } catch (error) {
      if (fileErrorCode(error) === "ENOENT") return null;
      throw error;
    }
    const key = Buffer.from(existing.trim(), "hex");
    if (key.length === 32) return key;
    throw new McpOAuthError(
      "本地 OAuth 密钥文件损坏，请删除后重新授权。",
      "token_store_failed",
    );
  };
  const loaded = await readExisting();
  if (loaded) return loaded;
  const key = randomBytes(32);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    // `wx` 独占创建：并发首次授权时只有一个写入生效，其余回读同一份密钥。
    await writeFile(keyPath, `${key.toString("hex")}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    return key;
  } catch (error) {
    if (fileErrorCode(error) !== "EEXIST") throw error;
    const winner = await readExisting();
    if (!winner)
      throw new McpOAuthError(
        "本地 OAuth 密钥文件无法创建，请重试。",
        "token_store_failed",
      );
    return winner;
  }
}

async function writeEncrypted(
  dir: string,
  fileName: string,
  payload: StoredTokens,
): Promise<void> {
  const key = await loadStorageKey(dir);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(payload), "utf8")),
    cipher.final(),
  ]);
  const envelope = JSON.stringify({
    version: 1,
    iv: base64url(iv),
    tag: base64url(cipher.getAuthTag()),
    data: base64url(encrypted),
  });
  await writeFile(path.join(dir, fileName), envelope, { mode: 0o600 });
}

async function readEncrypted(
  dir: string,
  fileName: string,
): Promise<StoredTokens | null> {
  let raw: string;
  try {
    raw = await readFile(path.join(dir, fileName), "utf8");
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return null;
    throw error;
  }
  try {
    const envelope = JSON.parse(raw) as {
      iv: string;
      tag: string;
      data: string;
    };
    const key = await loadStorageKey(dir);
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(envelope.iv, "base64url"),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, "base64url"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "base64url")),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8")) as StoredTokens;
  } catch (error) {
    // 解密失败说明文件被改动或密钥被替换：按「未授权」处理，不泄露细节到日志。
    if (error instanceof McpOAuthError) throw error;
    throw new McpOAuthError(
      "本地 OAuth 令牌无法解密，请重新授权。",
      "token_store_failed",
    );
  }
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  token_type?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

function readableTokenError(body: TokenResponse, status: number): string {
  const code = typeof body.error === "string" ? body.error : "";
  const description =
    typeof body.error_description === "string" ? body.error_description : "";
  // 上游会把凭据回显在错误文本里：进日志与错误消息前先脱敏。
  const detail = redactSecrets([code, description].filter(Boolean).join("："));
  return detail
    ? `授权服务器拒绝令牌请求（${detail}）。`
    : `授权服务器返回 HTTP ${status}。`;
}

/** 发现授权服务器端点：先取受保护资源元数据，再取授权服务器元数据。 */
async function discoverEndpoints(
  fetchImpl: typeof fetch,
  serverUrl: string,
): Promise<McpOAuthServerEndpoints> {
  const resourceUrl = assertHttpUrl(serverUrl, "受保护的 MCP 端点");
  const wellKnown = new URL(
    "/.well-known/oauth-protected-resource",
    resourceUrl.origin,
  );
  const resource = await fetchJson(fetchImpl, wellKnown.href).catch(() => null);
  const servers = Array.isArray(resource?.authorization_servers)
    ? resource.authorization_servers.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const authorizationServer = servers[0] ?? resourceUrl.origin;
  const metadataUrl = new URL(
    "/.well-known/oauth-authorization-server",
    authorizationServer,
  );
  const metadata = await fetchJson(fetchImpl, metadataUrl.href);
  const authorizationEndpoint =
    typeof metadata?.authorization_endpoint === "string"
      ? metadata.authorization_endpoint
      : "";
  const tokenEndpoint =
    typeof metadata?.token_endpoint === "string" ? metadata.token_endpoint : "";
  if (!authorizationEndpoint || !tokenEndpoint)
    throw new McpOAuthError(
      "授权服务器元数据缺少授权端点或令牌端点，请在设置里显式填写。",
      "discovery_failed",
    );
  const scopes = Array.isArray(metadata?.scopes_supported)
    ? metadata.scopes_supported.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  return { authorizationEndpoint, tokenEndpoint, scopes };
}

async function fetchJson(
  fetchImpl: typeof fetch,
  url: string,
): Promise<Record<string, unknown> | null> {
  const response = await fetchImpl(url, {
    headers: { accept: "application/json" },
    // 元数据不是授权流入口：3xx 一律拒绝，不跟随到未声明的主机。
    redirect: "error",
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new McpOAuthError(
      `读取授权服务器元数据失败（HTTP ${response.status}）。`,
      "discovery_failed",
    );
  }
  const parsed: unknown = await response.json().catch(() => null);
  return typeof parsed === "object" && parsed !== null
    ? (parsed as Record<string, unknown>)
    : null;
}

export interface McpOAuthBrokerOptions {
  /** 实例数据目录下的存储根（令牌与密钥都放这里，按实例隔离）。 */
  storageDir: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => number;
}

export function createMcpOAuthBroker(
  options: McpOAuthBrokerOptions,
): McpOAuthBroker {
  const fetchImpl = options.fetch ?? fetch;
  const now = options.now ?? (() => Date.now());
  /** 待完成授权：state → 事实。单进程内保存，过期即丢弃。 */
  const pending = new Map<string, PendingAuthorization>();
  /** 刷新单飞：同一服务器并发请求只打一次令牌端点。 */
  const refreshing = new Map<string, Promise<StoredTokens | null>>();

  const storageDir = async () => {
    const root = await options.storageDir();
    return path.join(root, "mcp-oauth");
  };

  const sweepPending = () => {
    const deadline = now();
    for (const [state, entry] of pending)
      if (entry.expiresAt <= deadline) pending.delete(state);
  };

  const exchange = async (input: {
    tokenEndpoint: string;
    form: Record<string, string>;
  }): Promise<TokenResponse> => {
    const response = await fetchImpl(input.tokenEndpoint, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      },
      body: new URLSearchParams(input.form).toString(),
      // 表单里有授权码、PKCE verifier 或 refresh_token：禁止任何 3xx 转发。
      redirect: "error",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => ({}))) as TokenResponse;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new McpOAuthError(
        readableTokenError(body, response.status),
        "token_exchange_failed",
      );
    }
    return body;
  };

  const toStored = (input: {
    serverUrl: string;
    body: TokenResponse;
    previous?: StoredTokens | null;
    clientId: string;
    clientSecret: string | null;
    tokenEndpoint: string;
  }): StoredTokens => {
    const accessToken =
      typeof input.body.access_token === "string"
        ? input.body.access_token
        : "";
    if (!accessToken)
      throw new McpOAuthError(
        "授权服务器没有返回访问令牌。",
        "token_exchange_failed",
      );
    const expiresIn =
      typeof input.body.expires_in === "number" &&
      Number.isFinite(input.body.expires_in)
        ? input.body.expires_in
        : null;
    const refreshToken =
      typeof input.body.refresh_token === "string"
        ? input.body.refresh_token
        : (input.previous?.refreshToken ?? null);
    return {
      serverUrl: input.serverUrl,
      accessToken,
      refreshToken,
      tokenType:
        typeof input.body.token_type === "string" && input.body.token_type
          ? input.body.token_type
          : (input.previous?.tokenType ?? "Bearer"),
      expiresAt: expiresIn === null ? null : now() + expiresIn * 1_000,
      scope:
        typeof input.body.scope === "string"
          ? input.body.scope
          : (input.previous?.scope ?? null),
      clientId: input.clientId,
      clientSecret: input.clientSecret,
      tokenEndpoint: input.tokenEndpoint,
    };
  };

  const refresh = async (
    stored: StoredTokens,
  ): Promise<StoredTokens | null> => {
    const refreshToken = stored.refreshToken;
    if (!refreshToken) return null;
    const inFlight = refreshing.get(stored.serverUrl);
    if (inFlight) return inFlight;
    const task = (async () => {
      try {
        const form: Record<string, string> = {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          client_id: stored.clientId,
        };
        if (stored.clientSecret) form.client_secret = stored.clientSecret;
        const body = await exchange({
          tokenEndpoint: stored.tokenEndpoint,
          form,
        });
        const next = toStored({
          serverUrl: stored.serverUrl,
          body,
          previous: stored,
          clientId: stored.clientId,
          clientSecret: stored.clientSecret,
          tokenEndpoint: stored.tokenEndpoint,
        });
        const dir = await storageDir();
        await writeEncrypted(dir, tokenFileName(stored.serverUrl), next);
        return next;
      } catch {
        // 刷新失败按未授权处理；调用方会得到 null 并提示重新授权。
        return null;
      } finally {
        refreshing.delete(stored.serverUrl);
      }
    })();
    refreshing.set(stored.serverUrl, task);
    return task;
  };

  return {
    async begin(request) {
      sweepPending();
      const serverUrl = assertHttpUrl(request.serverUrl, "MCP 端点").href;
      const redirectUri = assertHttpUrl(request.redirectUri, "回调地址").href;
      const endpoints =
        request.endpoints ?? (await discoverEndpoints(fetchImpl, serverUrl));
      const { verifier, challenge } = createPkcePair();
      const state = base64url(randomBytes(24));
      const clientId = request.clientId?.trim() || "kenfutwork-local";
      const authorizationUrl = new URL(endpoints.authorizationEndpoint);
      authorizationUrl.searchParams.set("response_type", "code");
      authorizationUrl.searchParams.set("client_id", clientId);
      authorizationUrl.searchParams.set("redirect_uri", redirectUri);
      authorizationUrl.searchParams.set("state", state);
      authorizationUrl.searchParams.set("code_challenge", challenge);
      authorizationUrl.searchParams.set("code_challenge_method", "S256");
      authorizationUrl.searchParams.set("resource", serverUrl);
      const scopes = request.scopes ?? endpoints.scopes ?? [];
      if (scopes.length > 0)
        authorizationUrl.searchParams.set("scope", scopes.join(" "));
      const expiresAt = now() + STATE_TTL_MS;
      pending.set(state, {
        state,
        verifier,
        redirectUri,
        serverUrl,
        clientId,
        clientSecret: request.clientSecret ?? null,
        tokenEndpoint: endpoints.tokenEndpoint,
        expiresAt,
      });
      return {
        state,
        authorizationUrl: authorizationUrl.href,
        expiresAt,
      };
    },

    async complete(input) {
      const entry = pending.get(input.state);
      // 一次性：不论成功失败都先消费 state，重放天然失效。
      pending.delete(input.state);
      if (!entry)
        throw new McpOAuthError(
          "授权请求已过期或不存在，请重新发起授权。",
          "state_not_found",
        );
      if (entry.expiresAt <= now())
        throw new McpOAuthError(
          "授权请求已超时，请重新发起授权。",
          "state_not_found",
        );
      if (input.error)
        throw new McpOAuthError(
          `授权被拒绝：${input.error}`,
          "authorization_denied",
        );
      const code = input.code?.trim();
      if (!code)
        throw new McpOAuthError(
          "回调缺少授权码，无法交换令牌。",
          "invalid_request",
        );
      const form: Record<string, string> = {
        grant_type: "authorization_code",
        code,
        redirect_uri: entry.redirectUri,
        client_id: entry.clientId,
        code_verifier: entry.verifier,
        resource: entry.serverUrl,
      };
      if (entry.clientSecret) form.client_secret = entry.clientSecret;
      const body = await exchange({
        tokenEndpoint: entry.tokenEndpoint,
        form,
      });
      const stored = toStored({
        serverUrl: entry.serverUrl,
        body,
        clientId: entry.clientId,
        clientSecret: entry.clientSecret,
        tokenEndpoint: entry.tokenEndpoint,
      });
      const dir = await storageDir();
      await writeEncrypted(dir, tokenFileName(entry.serverUrl), stored);
      return {
        serverUrl: stored.serverUrl,
        tokenType: stored.tokenType,
        expiresAt: stored.expiresAt,
        scope: stored.scope,
      };
    },

    async authorizationHeader(serverUrl) {
      const normalized = assertHttpUrl(serverUrl, "MCP 端点").href;
      const dir = await storageDir();
      const stored = await readEncrypted(dir, tokenFileName(normalized)).catch(
        () => null,
      );
      if (!stored) return null;
      const expired =
        stored.expiresAt !== null &&
        stored.expiresAt - EXPIRY_REFRESH_BUFFER_MS <= now();
      const current = expired ? await refresh(stored) : stored;
      if (!current) return null;
      return `${current.tokenType || "Bearer"} ${current.accessToken}`;
    },

    async status(serverUrl) {
      const normalized = assertHttpUrl(serverUrl, "MCP 端点").href;
      const dir = await storageDir();
      const stored = await readEncrypted(dir, tokenFileName(normalized)).catch(
        () => null,
      );
      if (!stored) return { authorized: false, expiresAt: null, scope: null };
      const valid = stored.expiresAt === null || stored.expiresAt > now();
      return {
        authorized: valid,
        expiresAt: stored.expiresAt,
        scope: stored.scope,
      };
    },

    async disconnect(serverUrl) {
      const normalized = assertHttpUrl(serverUrl, "MCP 端点").href;
      const dir = await storageDir();
      await rm(path.join(dir, tokenFileName(normalized)), { force: true });
    },
  };
}
