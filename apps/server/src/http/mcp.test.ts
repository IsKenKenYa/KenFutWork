import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isLocalAccessExempt } from "../features/local-access/plugin.js";
import type { LocalInstanceService } from "../features/local-instance/types.js";
import type { McpService } from "../features/mcp/mcp-service.js";
import { createMcpOAuthBroker } from "../features/mcp/oauth-broker.js";
import { registerMcpRoutes } from "./mcp.js";

/**
 * OAuth 回调的本机接入边界：浏览器从授权服务器跳回来时不带 Cookie，
 * 回调路由必须凭一次性 state 放行；其余 MCP 路由继续要求本机接入凭据。
 * 使用真实授权服务器（`node:http`）与真实加密存储，不伪造 state 校验。
 */

const CALLBACK = "http://127.0.0.1:3001/api/mcp/oauth/callback";
const ACTOR = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "client",
};

let dir = "";
let tokenServer: Server | undefined;
let tokenBaseUrl = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "kfw-mcp-route-"));
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (request.method === "POST" && url.pathname === "/token") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          access_token: "access-route",
          token_type: "Bearer",
          expires_in: 3_600,
          scope: "mcp:tools",
        }),
      );
      return;
    }
    response.writeHead(404).end("not found");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("测试授权服务器没有监听端口。");
  tokenBaseUrl = `http://127.0.0.1:${address.port}`;
  tokenServer = server;
});

afterEach(async () => {
  await new Promise<void>((resolve) => {
    tokenServer?.close(() => resolve());
  });
  tokenServer = undefined;
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

async function fixture() {
  const broker = createMcpOAuthBroker({ storageDir: async () => dir });
  const app = Fastify();
  // 复刻本机接入总门：路由没声明 skipLocalAccess 且没有凭据时一律 401。
  app.addHook("onRequest", async (request, reply) => {
    if (
      isLocalAccessExempt({
        method: request.method,
        url: request.url,
        routeConfig: request.routeOptions?.config,
      })
    )
      return;
    return reply
      .code(401)
      .send({ error: { code: "unauthorized", message: "本机访问未授权。" } });
  });
  await registerMcpRoutes(app, {
    localAccess: { authenticate: async () => ACTOR },
    localInstance: {
      resolve: async () => ACTOR,
    } as unknown as LocalInstanceService,
    service: {} as unknown as McpService,
    oauth: broker,
  });
  return { app, broker };
}

it("浏览器回跳不带 Cookie，凭一次性 state 换取令牌成功", async () => {
  const { app, broker } = await fixture();
  const pending = await broker.begin({
    serverUrl: `${tokenBaseUrl}/mcp`,
    redirectUri: CALLBACK,
    endpoints: {
      authorizationEndpoint: `${tokenBaseUrl}/authorize`,
      tokenEndpoint: `${tokenBaseUrl}/token`,
    },
  });
  const response = await app.inject({
    method: "GET",
    url: `/api/mcp/oauth/callback?state=${pending.state}&code=auth-code-1`,
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    serverUrl: `${tokenBaseUrl}/mcp`,
    tokenType: "Bearer",
    expiresAt: expect.any(Number),
    scope: "mcp:tools",
  });
  // 回调本身不要求、也不下发任何本机接入 Cookie。
  expect(response.headers["set-cookie"]).toBeUndefined();
  await app.close();
});

it("回调路由之外的 MCP 路由仍要求本机接入凭据", async () => {
  const { app } = await fixture();
  const response = await app.inject({
    method: "GET",
    url: `/api/mcp/oauth/status?serverUrl=${encodeURIComponent(`${tokenBaseUrl}/mcp`)}`,
  });
  expect(response.statusCode).toBe(401);
  expect(response.json()).toEqual({
    error: { code: "unauthorized", message: "本机访问未授权。" },
  });
  await app.close();
});

it("无效 state 的回调被拒绝为 400，不换令牌", async () => {
  const { app } = await fixture();
  const response = await app.inject({
    method: "GET",
    url: "/api/mcp/oauth/callback?state=unknown-state&code=auth-code-1",
  });
  expect(response.statusCode).toBe(400);
  expect(response.json()).toMatchObject({
    error: { code: "mcp_oauth_failed" },
  });
  await app.close();
});
