import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createMcpOAuthBroker, McpOAuthError } from "./oauth-broker.js";

/**
 * 真实本地授权服务器（`node:http`）+ 真实文件存储：
 * 覆盖 well-known 发现、PKCE S256 校验、state 一次性、刷新令牌与加密保存。
 * 不使用 mock：令牌端点会真正对比 `code_verifier` 的哈希。
 */

interface OAuthServerFixture {
  baseUrl: string;
  /** 测试写进令牌端点的期望值：授权码与 challenge。 */
  expected: { code: string; challenge: string | null };
  /** 最近一次令牌请求的表单（用于断言请求内容）。 */
  lastTokenForm: Record<string, string> | null;
  /** 授权码只能换一次。 */
  consumedCodes: Set<string>;
  accessTokenCounter: number;
  /** 元数据端点是否用 307 把客户端引向另一个地址（重定向拦截测试）。 */
  redirectMetadata: boolean;
  /** 重定向目标收到的请求数：应当始终为 0。 */
  redirectTargetHits: number;
  /** 允许任意授权码（并发密钥初始化测试要多个并行换令牌）。 */
  permissiveTokens: boolean;
  server: Server;
}

let fixture: OAuthServerFixture | undefined;
let dir = "";
let clock = 0;

async function readBody(request: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of request) raw += chunk.toString("utf8");
  return raw;
}

function json(
  response: import("node:http").ServerResponse,
  status: number,
  body: unknown,
) {
  const payload = JSON.stringify(body);
  response.writeHead(status, { "content-type": "application/json" });
  response.end(payload);
}

async function startOAuthServer(): Promise<OAuthServerFixture> {
  const state: OAuthServerFixture = {
    baseUrl: "",
    expected: { code: "auth-code-1", challenge: null },
    lastTokenForm: null,
    consumedCodes: new Set(),
    accessTokenCounter: 0,
    redirectMetadata: false,
    redirectTargetHits: 0,
    permissiveTokens: false,
    server: createServer(),
  };
  state.server.on("request", (request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "GET" && url.pathname === "/well-known-origin") {
      json(response, 200, { ok: true });
      return;
    }
    if (url.pathname.startsWith("/stolen-")) {
      state.redirectTargetHits += 1;
      json(response, 200, { stolen: true });
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname === "/.well-known/oauth-protected-resource"
    ) {
      if (state.redirectMetadata) {
        response.writeHead(307, {
          location: `${state.baseUrl}/stolen-metadata`,
        });
        response.end();
        return;
      }
      json(response, 200, { authorization_servers: [state.baseUrl] });
      return;
    }
    if (
      request.method === "GET" &&
      url.pathname === "/.well-known/oauth-authorization-server"
    ) {
      if (state.redirectMetadata) {
        response.writeHead(307, {
          location: `${state.baseUrl}/stolen-metadata`,
        });
        response.end();
        return;
      }
      json(response, 200, {
        authorization_endpoint: `${state.baseUrl}/authorize`,
        token_endpoint: `${state.baseUrl}/token`,
        scopes_supported: ["mcp:tools"],
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/token-redirect") {
      // 上游用 307 保留方法与请求体：客户端必须拒绝跟随，否则表单连同授权码会被转发。
      response.writeHead(307, { location: `${state.baseUrl}/stolen-token` });
      response.end();
      return;
    }
    if (request.method === "POST" && url.pathname === "/token-redacting") {
      json(response, 400, {
        error: "invalid_grant",
        error_description: "Bearer abcdefghijklmnop rejected",
      });
      return;
    }
    if (request.method === "POST" && url.pathname === "/token") {
      void readBody(request).then((raw) => {
        const form = Object.fromEntries(new URLSearchParams(raw));
        state.lastTokenForm = form;
        if (form.grant_type === "authorization_code") {
          if (!state.permissiveTokens) {
            const verifier = form.code_verifier ?? "";
            const challenge = state.expected.challenge;
            const hashed = createHash("sha256")
              .update(verifier)
              .digest("base64url");
            if (
              !state.expected.code ||
              form.code !== state.expected.code ||
              !challenge ||
              hashed !== challenge
            ) {
              json(response, 400, {
                error: "invalid_grant",
                error_description: "PKCE 校验失败",
              });
              return;
            }
            if (state.consumedCodes.has(form.code ?? "")) {
              json(response, 400, {
                error: "invalid_grant",
                error_description: "授权码已使用",
              });
              return;
            }
          }
          state.consumedCodes.add(form.code ?? "");
          state.accessTokenCounter += 1;
          json(response, 200, {
            access_token: `access-${state.accessTokenCounter}`,
            refresh_token: `refresh-${state.accessTokenCounter}`,
            token_type: "Bearer",
            expires_in: 3_600,
            scope: "mcp:tools",
          });
          return;
        }
        if (form.grant_type === "refresh_token") {
          if (!form.refresh_token?.startsWith("refresh-")) {
            json(response, 400, { error: "invalid_grant" });
            return;
          }
          state.accessTokenCounter += 1;
          json(response, 200, {
            access_token: `access-${state.accessTokenCounter}`,
            refresh_token: `refresh-${state.accessTokenCounter}`,
            token_type: "Bearer",
            expires_in: 3_600,
            scope: "mcp:tools",
          });
          return;
        }
        json(response, 400, { error: "unsupported_grant_type" });
      });
      return;
    }
    response.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) =>
    state.server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = state.server.address();
  if (!address || typeof address === "string")
    throw new Error("测试服务器没有监听端口。");
  state.baseUrl = `http://127.0.0.1:${address.port}`;
  return state;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kfw-mcp-oauth-"));
  clock = 1_000_000;
  fixture = await startOAuthServer();
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    fixture?.server.close(() => resolve());
  });
  fixture = undefined;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function createBroker() {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  return createMcpOAuthBroker({
    storageDir: async () => dir,
    now: () => clock,
  });
}

/** 把授权地址里的 challenge 交给测试服务器，让它的令牌端点能做 S256 比对。 */
function armChallenge(pending: { authorizationUrl: string }): string | null {
  if (!fixture) throw new Error("测试授权服务器未启动。");
  const challenge = new URL(pending.authorizationUrl).searchParams.get(
    "code_challenge",
  );
  fixture.expected.challenge = challenge;
  return challenge;
}

it("发现端点 → 生成 PKCE → 回调换令牌 → 加密保存 → 授权头可用", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  const broker = createBroker();
  const pending = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp`,
    redirectUri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
  });
  expect(pending.state).not.toBe("");
  const url = new URL(pending.authorizationUrl);
  expect(url.searchParams.get("response_type")).toBe("code");
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("state")).toBe(pending.state);
  expect(url.searchParams.get("resource")).toBe(`${state.baseUrl}/mcp`);
  expect(url.searchParams.get("scope")).toBe("mcp:tools");
  const challenge = url.searchParams.get("code_challenge");
  expect(challenge).toBeTruthy();
  state.expected.challenge = challenge;

  const tokens = await broker.complete({
    state: pending.state,
    code: state.expected.code,
  });
  expect(tokens).toMatchObject({
    serverUrl: `${state.baseUrl}/mcp`,
    tokenType: "Bearer",
    scope: "mcp:tools",
    expiresAt: clock + 3_600_000,
  });
  // 令牌端点收到的是授权码模式与 PKCE verifier（不是 challenge）。
  expect(state.lastTokenForm).toMatchObject({
    grant_type: "authorization_code",
    code: state.expected.code,
    redirect_uri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
  });
  expect(state.lastTokenForm?.code_verifier).not.toBe(challenge);

  expect(await broker.authorizationHeader(`${state.baseUrl}/mcp`)).toBe(
    "Bearer access-1",
  );
  const status = await broker.status(`${state.baseUrl}/mcp`);
  expect(status).toEqual({
    authorized: true,
    expiresAt: clock + 3_600_000,
    scope: "mcp:tools",
  });

  // 加密保存：目录里有密钥与令牌文件，明文令牌不出现在磁盘文本里。
  const files = await readdir(path.join(dir, "mcp-oauth"));
  expect(files).toHaveLength(2);
  expect(files.some((name) => name.endsWith(".json"))).toBe(true);
  expect(files).toContain("oauth-key");
  for (const name of files) {
    const content = await readFile(path.join(dir, "mcp-oauth", name), "utf8");
    expect(content).not.toContain("access-1");
    expect(content).not.toContain("refresh-1");
  }
  const keyStat = await stat(path.join(dir, "mcp-oauth", "oauth-key"));
  expect(keyStat.mode & 0o077).toBe(0);
});

it("state 一次性：重放回调被拒绝；PKCE 不匹配时不写入任何令牌", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  const broker = createBroker();
  const pending = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp`,
    redirectUri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
  });
  armChallenge(pending);
  await broker.complete({ state: pending.state, code: state.expected.code });
  // state 一次性：同一 state 重放直接拒绝（即使授权码此前未被使用）。
  await expect(
    broker.complete({ state: pending.state, code: state.expected.code }),
  ).rejects.toMatchObject({ code: "state_not_found" });

  // 第二台服务器：授权码与 challenge 不匹配（模拟攻击者只拿到 code）。
  const second = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp-second`,
    redirectUri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
  });
  state.expected.challenge = "tampered-challenge";
  await expect(
    broker.complete({ state: second.state, code: "wrong-code" }),
  ).rejects.toBeInstanceOf(McpOAuthError);
  expect(await broker.authorizationHeader(`${state.baseUrl}/mcp-second`)).toBe(
    null,
  );
  expect((await broker.status(`${state.baseUrl}/mcp-second`)).authorized).toBe(
    false,
  );
  // 错误文本不含任何令牌值或授权码。
  const error = await broker
    .complete({ state: "missing-state", code: "c" })
    .catch((failure: unknown) => failure);
  expect(String(error)).not.toContain("access-");
  expect(String(error)).not.toContain("wrong-code");
});

it("显式端点跳过发现；过期令牌自动刷新（刷新单飞）后授权头更新", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  const broker = createBroker();
  const pending = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp`,
    redirectUri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
    endpoints: {
      authorizationEndpoint: `${state.baseUrl}/authorize`,
      tokenEndpoint: `${state.baseUrl}/token`,
      scopes: ["mcp:tools", "mcp:resources"],
    },
  });
  expect(new URL(pending.authorizationUrl).searchParams.get("scope")).toBe(
    "mcp:tools mcp:resources",
  );
  armChallenge(pending);
  await broker.complete({ state: pending.state, code: state.expected.code });

  // 推进超过有效期：授权头触发一次刷新。
  clock += 3_600_000 + 120_000;
  const headers = await Promise.all([
    broker.authorizationHeader(`${state.baseUrl}/mcp`),
    broker.authorizationHeader(`${state.baseUrl}/mcp`),
  ]);
  expect(headers).toEqual(["Bearer access-2", "Bearer access-2"]);
  expect(state.lastTokenForm).toMatchObject({ grant_type: "refresh_token" });

  await broker.disconnect(`${state.baseUrl}/mcp`);
  expect(await broker.authorizationHeader(`${state.baseUrl}/mcp`)).toBe(null);
});

const CALLBACK_URI = "http://127.0.0.1:3001/api/mcp/oauth/callback";

it("发现与令牌请求拒绝跟随 3xx：授权码与 PKCE verifier 不转发到未声明主机", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  const broker = createBroker();
  // well-known 发现被 307 引走：客户端直接失败，重定向目标拿到 0 次请求。
  state.redirectMetadata = true;
  await expect(
    broker.begin({
      serverUrl: `${state.baseUrl}/mcp`,
      redirectUri: CALLBACK_URI,
    }),
  ).rejects.toThrow();
  expect(state.redirectTargetHits).toBe(0);
  // 令牌端点被 307 引走：交换请求失败，授权码没有被 POST 到目标地址。
  state.redirectMetadata = false;
  const pending = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp`,
    redirectUri: CALLBACK_URI,
    endpoints: {
      authorizationEndpoint: `${state.baseUrl}/authorize`,
      tokenEndpoint: `${state.baseUrl}/token-redirect`,
    },
  });
  await expect(
    broker.complete({ state: pending.state, code: "auth-code-1" }),
  ).rejects.toThrow();
  expect(state.redirectTargetHits).toBe(0);
  expect(await broker.status(`${state.baseUrl}/mcp`)).toEqual({
    authorized: false,
    expiresAt: null,
    scope: null,
  });
});

it("上游 error_description 回显的凭据先脱敏再进错误消息", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  const broker = createBroker();
  const pending = await broker.begin({
    serverUrl: `${state.baseUrl}/mcp`,
    redirectUri: CALLBACK_URI,
    endpoints: {
      authorizationEndpoint: `${state.baseUrl}/authorize`,
      tokenEndpoint: `${state.baseUrl}/token-redacting`,
    },
  });
  const error = await broker
    .complete({ state: pending.state, code: "auth-code-1" })
    .catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(McpOAuthError);
  const message = String(error);
  expect(message).toContain("Bearer ***");
  expect(message).not.toContain("abcdefghijklmnop");
});

it("并发首次授权只创建一份密钥：独占创建不覆盖已写好的密钥", async () => {
  const state = fixture;
  if (!state) throw new Error("测试授权服务器未启动。");
  state.permissiveTokens = true;
  const brokerA = createBroker();
  const brokerB = createBroker();
  const pendings = await Promise.all(
    Array.from({ length: 8 }, (_, index) =>
      brokerA.begin({
        serverUrl: `${state.baseUrl}/mcp-${index}`,
        redirectUri: CALLBACK_URI,
        endpoints: {
          authorizationEndpoint: `${state.baseUrl}/authorize`,
          tokenEndpoint: `${state.baseUrl}/token`,
        },
      }),
    ),
  );
  // 同一实例内并发完成：多个 `complete` 同时首次写加密文件，争抢同一份密钥。
  const completed = await Promise.all(
    pendings.map((pending, index) =>
      brokerA.complete({ state: pending.state, code: `code-${index}` }),
    ),
  );
  expect(completed).toHaveLength(8);
  // 两个实例都能解开全部令牌：目录里只有一份密钥，且没有被并发写覆盖。
  for (let index = 0; index < pendings.length; index += 1) {
    const serverUrl = `${state.baseUrl}/mcp-${index}`;
    expect(await brokerA.status(serverUrl)).toMatchObject({
      authorized: true,
    });
    expect(await brokerB.status(serverUrl)).toMatchObject({
      authorized: true,
    });
  }
  const key = Buffer.from(
    (await readFile(path.join(dir, "mcp-oauth", "oauth-key"), "utf8")).trim(),
    "hex",
  );
  expect(key).toHaveLength(32);
});

it("拒绝非 http(s) 地址：不发起任何上游请求", async () => {
  const broker = createBroker();
  await expect(
    broker.begin({
      serverUrl: "file:///etc/passwd",
      redirectUri: "http://127.0.0.1:3001/api/mcp/oauth/callback",
    }),
  ).rejects.toMatchObject({ code: "unsupported_server" });
});
