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
