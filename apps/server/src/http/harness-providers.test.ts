import { harnessProviderListResponseSchema } from "@kenfutwork/shared";
import Fastify from "fastify";
import { expect, it } from "vitest";
import { registerHarnessProviderRoutes } from "./harness-providers.js";

it("Harness 驱动清单只返回已注册摘要并拒绝未认证请求", async () => {
  const app = Fastify();
  const localAccess = {
    authenticate: async (request: { headers: Record<string, unknown> }) =>
      request.headers.authorization === "Bearer token"
        ? { instanceId: "instance", accessClientId: "client" }
        : null,
  };
  registerHarnessProviderRoutes(app, {
    localAccess,
    list: () => [
      {
        id: "first-party",
        displayName: "内置引擎",
        capabilities: {
          context: "host",
          compaction: true,
          branch: true,
          subagents: true,
          nativeTools: false,
        },
        provider: {
          id: "first-party",
          open: async () => {
            throw new Error("unused");
          },
        },
      },
    ],
  });
  const unauthorized = await app.inject({
    method: "GET",
    url: "/api/instance/harness-providers",
  });
  expect(unauthorized.statusCode).toBe(401);
  const response = await app.inject({
    method: "GET",
    url: "/api/instance/harness-providers",
    headers: { authorization: "Bearer token" },
  });
  expect(response.statusCode).toBe(200);
  expect(
    harnessProviderListResponseSchema.parse(response.json()).providers,
  ).toEqual([
    {
      id: "first-party",
      displayName: "内置引擎",
      capabilities: {
        context: "host",
        compaction: true,
        branch: true,
        subagents: true,
        nativeTools: false,
      },
    },
  ]);
  await app.close();
});

it("多智能体驱动按驱动 id:智能体 id 展开，读取失败时不阻断其它驱动", async () => {
  const app = Fastify();
  const localAccess = {
    authenticate: async (request: { headers: Record<string, unknown> }) =>
      request.headers.authorization === "Bearer token"
        ? { instanceId: "instance-1", accessClientId: "client" }
        : null,
  };
  const seenInstances: string[] = [];
  registerHarnessProviderRoutes(app, {
    localAccess,
    list: async () => [
      {
        id: "first-party",
        displayName: "内置引擎",
        capabilities: {
          context: "host",
          compaction: true,
          branch: true,
          subagents: true,
          nativeTools: false,
        },
        provider: {
          id: "first-party",
          open: async () => {
            throw new Error("unused");
          },
        },
      },
      {
        id: "mausbot",
        displayName: "MausBot",
        capabilities: {
          context: "native",
          compaction: false,
          branch: false,
          subagents: false,
          nativeTools: false,
        },
        provider: {
          id: "mausbot",
          open: async () => {
            throw new Error("unused");
          },
        },
        listAgents: async ({ instanceId }) => {
          seenInstances.push(instanceId);
          return [
            { id: "bot-1", displayName: "负责人 · Lead" },
            { id: "bot-2", displayName: "助手" },
          ];
        },
      },
      {
        id: "broken",
        displayName: "离线驱动",
        capabilities: {
          context: "host",
          compaction: false,
          branch: false,
          subagents: false,
          nativeTools: false,
        },
        provider: {
          id: "broken",
          open: async () => {
            throw new Error("unused");
          },
        },
        listAgents: async () => {
          throw new Error("offline");
        },
      },
    ],
  });
  const response = await app.inject({
    method: "GET",
    url: "/api/instance/harness-providers",
    headers: { authorization: "Bearer token" },
  });
  expect(response.statusCode).toBe(200);
  expect(
    harnessProviderListResponseSchema
      .parse(response.json())
      .providers.map((provider) => [provider.id, provider.displayName]),
  ).toEqual([
    ["first-party", "内置引擎"],
    ["mausbot:bot-1", "MausBot · 负责人 · Lead"],
    ["mausbot:bot-2", "MausBot · 助手"],
  ]);
  expect(seenInstances).toEqual(["instance-1"]);
  await app.close();
});
