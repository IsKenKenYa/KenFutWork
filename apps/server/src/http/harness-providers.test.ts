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
      agentRef: "first-party",
      providerId: "first-party",
      displayName: "内置引擎",
      iconKind: "first-party",
      available: true,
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

it("listAgents 展开本机 Agent 并隔离单个驱动探测失败", async () => {
  const app = Fastify();
  const localAccess = {
    authenticate: async () => ({
      instanceId: "instance",
      accessClientId: "client",
    }),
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
      {
        id: "broken-driver",
        displayName: "故障驱动",
        capabilities: {
          context: "host",
          compaction: false,
          branch: false,
          subagents: false,
          nativeTools: true,
        },
        listAgents: async () => {
          throw new Error("probe boom");
        },
        provider: {
          id: "broken-driver",
          open: async () => {
            throw new Error("unused");
          },
        },
      },
      {
        id: "opencode",
        displayName: "OpenCode",
        capabilities: {
          context: "host",
          compaction: true,
          branch: false,
          subagents: false,
          nativeTools: true,
        },
        listAgents: async () => [
          {
            id: "opencode:default",
            agentRef: "opencode:default",
            providerId: "opencode",
            displayName: "OpenCode",
            capabilities: {
              context: "host",
              compaction: true,
              branch: false,
              subagents: false,
              nativeTools: true,
            },
            iconKind: "opencode",
            authMode: "native",
            authModes: ["native", "host-provider"],
            available: true,
            version: "1.18.30",
            binaryPath: "D:\\nvm\\v22.20.0\\opencode.cmd",
            signedIn: true,
            supportsDirectInvocation: true,
          },
        ],
        provider: {
          id: "opencode",
          open: async () => {
            throw new Error("unused");
          },
        },
      },
    ],
  });
  const response = await app.inject({
    method: "GET",
    url: "/api/instance/harness-providers",
  });
  expect(response.statusCode).toBe(200);
  const providers = harnessProviderListResponseSchema.parse(
    response.json(),
  ).providers;
  expect(providers.map((item) => item.id)).toEqual([
    "first-party",
    "opencode:default",
  ]);
  expect(providers[1]).toMatchObject({
    providerId: "opencode",
    iconKind: "opencode",
    authMode: "native",
    authModes: ["native", "host-provider"],
    available: true,
    version: "1.18.30",
  });
  await app.close();
});

it("多驱动 listAgents 并行探测且保持注册顺序", async () => {
  const app = Fastify();
  const makeDelayedProvider = (id: string, delayMs: number) => ({
    id,
    displayName: id,
    capabilities: {
      context: "host" as const,
      compaction: false,
      branch: true,
      subagents: false,
      nativeTools: true,
    },
    listAgents: async () => {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return [
        {
          id: `${id}:default`,
          agentRef: `${id}:default`,
          providerId: id,
          displayName: id,
          capabilities: {
            context: "host" as const,
            compaction: false,
            branch: true,
            subagents: false,
            nativeTools: true,
          },
          iconKind: "generic" as const,
          available: true,
        },
      ];
    },
    provider: {
      id,
      open: async () => {
        throw new Error("unused");
      },
    },
  });

  registerHarnessProviderRoutes(app, {
    localAccess: {
      authenticate: async () => ({
        instanceId: "inst-1",
        accessClientId: "desktop",
      }),
    },
    list: () => [
      makeDelayedProvider("driver-a", 70),
      makeDelayedProvider("driver-b", 70),
      makeDelayedProvider("driver-c", 70),
    ],
  });

  const startedAt = Date.now();
  const response = await app.inject({
    method: "GET",
    url: "/api/instance/harness-providers",
  });
  const elapsedMs = Date.now() - startedAt;

  expect(response.statusCode).toBe(200);
  expect(
    harnessProviderListResponseSchema
      .parse(response.json())
      .providers.map((item) => item.id),
  ).toEqual(["driver-a:default", "driver-b:default", "driver-c:default"]);
  // 3 个 70ms 探测并行执行应明显快于 210ms 串行耗时
  expect(elapsedMs).toBeLessThan(180);
  await app.close();
});
