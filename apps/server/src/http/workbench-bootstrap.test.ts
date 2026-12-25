import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { registerWorkbenchBootstrapRoutes } from "./workbench-bootstrap.js";

describe("GET /api/workbench/bootstrap", () => {
  it("未认证请求返回 401 且不触发任何子路由读取", async () => {
    const app = Fastify();
    let hit = 0;
    app.get("/api/plugins", async () => {
      hit += 1;
      return { plugins: [] };
    });
    await registerWorkbenchBootstrapRoutes(app, {
      localAccess: { authenticate: async () => null },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/workbench/bootstrap",
    });
    expect(response.statusCode).toBe(401);
    expect(hit).toBe(0);
  });

  it("单次并行聚合全部已挂载子路由并隔离未挂载或失败的子域", async () => {
    const app = Fastify();
    const actor = {
      instanceId: "11111111-1111-4111-8111-111111111111",
      accessClientId: null,
    };
    let seenOpenDesignHost = "";
    app.get("/api/instance", async () => ({
      instanceId: actor.instanceId,
      mode: "desktop",
      dataDir: "/tmp/kfw",
      listenAddress: "127.0.0.1:3001",
    }));
    app.get("/api/plugins", async () => ({
      plugins: [],
    }));
    app.get("/api/work/host/status", async () => ({
      enabled: true,
      registeredEditors: 2,
      reasons: [],
    }));
    app.get("/api/open-design/host/status", async (request) => {
      seenOpenDesignHost = String(request.headers.host ?? "");
      return {
        enabled: true,
        frontendUrl: `http://${seenOpenDesignHost}`,
        reasons: [],
      };
    });
    // 故意让 flow 返回 503、settings/voice/workspaces 不注册，验证单域故障不拖垮整体
    app.get("/api/flow/host/status", async (_request, reply) =>
      reply.code(503).send({ error: { code: "unavailable", message: "down" } }),
    );

    await registerWorkbenchBootstrapRoutes(app, {
      localAccess: { authenticate: async () => actor },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/workbench/bootstrap",
      headers: { host: "127.0.0.1:39001" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const body = response.json();
    expect(body.instance.instanceId).toBe(actor.instanceId);
    expect(body.plugins).toEqual([]);
    expect(body.workStatus).toEqual({
      enabled: true,
      registeredEditors: 2,
      reasons: [],
    });
    expect(body.openDesignStatus).toEqual({
      enabled: true,
      frontendUrl: "http://127.0.0.1:39001",
      reasons: [],
    });
    expect(body.flowStatus).toBeNull();
    expect(body.settings).toBeNull();
    expect(body.voiceSettings).toBeNull();
    expect(body.workspaces).toBeNull();
  });

  it("注入领域服务时直调进程内实现，不触发对应路由的 app.inject", async () => {
    const app = Fastify();
    const actor = {
      instanceId: "11111111-1111-4111-8111-111111111111",
      accessClientId: "desktop",
    };
    let injectHits = 0;
    for (const path of [
      "/api/instance",
      "/api/instance/settings",
      "/api/plugins",
      "/api/code-ui/workspaces",
    ]) {
      app.get(path, async () => {
        injectHits += 1;
        return {};
      });
    }
    await registerWorkbenchBootstrapRoutes(app, {
      localAccess: { authenticate: async () => actor },
      direct: {
        localInstance: {
          resolve: async () => ({
            instanceId: actor.instanceId,
            mode: "desktop" as const,
            dataDir: "/kfw-direct-test",
            listenAddress: "127.0.0.1:3001",
          }),
        } as never,
        codeUi: {
          listWorkspaces: async () => [],
        } as never,
      },
    });

    const response = await app.inject({
      method: "GET",
      url: "/api/workbench/bootstrap",
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.instance.dataDir).toBe("/kfw-direct-test");
    expect(body.workspaces).toEqual([]);
    // instance 与 workspaces 走直调，只有未注入的 settings/plugins 才走回退路由
    expect(injectHits).toBe(2);
    await app.close();
  });
});
