import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { createRuntimeTestInstance } from "../agent/runtime-test-fixtures.js";
import {
  CANVAS_RPC_GRANT_HEADER,
  createCanvasRpcGrantRegistry,
} from "../features/canvas/rpc-grant.js";
import { createExecutionScopes } from "../features/execution/scope-service.js";
import { registerGenerateRoutes } from "./generate.js";
import { registerImageModelRoutes } from "./image-models.js";
import { registerVideoModelRoutes } from "./video-models.js";

/**
 * 直连生成路由的**会话上下文**回归（§4.8 自定义头占位符）。
 *
 * 背景：`/api/agent/generate-video` 建的 job 行带着 `session_id/thread_id`，
 * worker 侧正是按 job 行的这两列渲染 `{{sessionId}}` —— 所以「请求里带的会话有没有
 * 落进 job 行」是这条链路的关键，光看路由参数不够。
 */

const ACTOR = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "22222222-2222-4222-8222-222222222222",
};

const SESSION_ID = "3f1a1111-2222-4333-8444-555555555555";

function buildGenerateApp() {
  const createdJobs: Array<Record<string, unknown>> = [];
  const localInstance = createRuntimeTestInstance(ACTOR.instanceId);
  const app = Fastify();
  const jobService = {
    createJobs: vi.fn(
      async (_actor: unknown, input: Record<string, unknown>) => {
        createdJobs.push(input);
        return [
          { id: "33333333-3333-4333-8333-333333333333", status: "queued" },
        ];
      },
    ),
    createJob: vi.fn(
      async (_actor: unknown, input: Record<string, unknown>) => {
        createdJobs.push(input);
        return { id: "33333333-3333-4333-8333-333333333333", status: "queued" };
      },
    ),
  };
  void registerGenerateRoutes(app, {
    localAccess: { authenticate: async () => ACTOR },
    localInstance,
    modelProviders: {
      resolveCredentials: async () => ({
        protocol: "openai-compatible",
        apiKey: "BYOK",
        models: [],
        configRevision: 1,
      }),
    } as never,
    jobService: jobService as never,
  });
  return { app, createdJobs, jobService, localInstance };
}

describe("直连生成：会话上下文落进 job 行（§4.8 占位符渲染依赖它）", () => {
  it("图片与视频一样受理为后台Job并返回共享提交结果", async () => {
    const { app, createdJobs } = buildGenerateApp();
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { error: { message: "测试禁止供应商直连" } },
        { status: 400 },
      ),
    );
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        payload: {
          prompt: "猫",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
        },
      });
      expect(response.statusCode).toBe(202);
      expect(response.json()).toMatchObject({
        jobs: [
          { job_id: "33333333-3333-4333-8333-333333333333", status: "queued" },
        ],
      });
      expect(createdJobs[0]).toMatchObject({
        jobType: "image_generation",
        payload: { prompt: "猫", model: "image" },
      });
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
  it("视频受理传递客户端持久请求标识", async () => {
    const { app, createdJobs } = buildGenerateApp();
    const requestId = "aaaaaaaa-1111-4111-8111-111111111111";
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload: {
          requestId,
          prompt: "猫",
          model: "video",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
        },
      });
      expect(response.statusCode).toBe(202);
      expect(createdJobs[0]).toMatchObject({ requestId });
    } finally {
      await app.close();
    }
  });
  it("入队失败释放实例准入；准备迁移后拒绝新任务且不再提交", async () => {
    const { app, jobService, localInstance } = buildGenerateApp();
    const payload = {
      prompt: "一只猫在跑",
      model: "seedance-1-0-pro-250528",
      providerInstanceId: "11111111-2222-4333-8444-555555555555",
    };
    jobService.createJob.mockRejectedValueOnce(new Error("队列不可用"));
    try {
      const failed = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload,
      });
      expect(failed.statusCode).toBe(502);
      expect(localInstance.activeAdmissionCount()).toBe(0);
      await localInstance.beginMaintenance(async () => {});
      const draining = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload,
      });
      expect(draining.statusCode).toBe(503);
      expect(draining.json().error.code).toBe("instance_draining");
      expect(jobService.createJob).toHaveBeenCalledTimes(1);
      expect(localInstance.activeAdmissionCount()).toBe(0);
    } finally {
      await app.close();
    }
  });

  it("generate-video 带 sessionId：写入 job 行的 session_id", async () => {
    const { app, createdJobs } = buildGenerateApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload: {
          prompt: "一只猫在跑",
          model: "seedance-1-0-pro-250528",
          providerInstanceId: "11111111-2222-3333-8444-555555555555",
          sessionId: SESSION_ID,
        },
      });

      expect(response.statusCode).toBe(202);
      expect(response.json().jobs[0].job_id).toBeTruthy();
      expect(createdJobs).toHaveLength(1);
      expect(createdJobs[0]?.sessionId).toBe(SESSION_ID);
      expect(createdJobs[0]).toMatchObject({ interactiveRequest: true });
    } finally {
      await app.close();
    }
  });

  it("不带会话时不留 session_id（实例若配了占位符会 fail loud，而不是拿到假值）", async () => {
    const { app, createdJobs } = buildGenerateApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload: {
          prompt: "一只猫在跑",
          model: "seedance-1-0-pro-250528",
          providerInstanceId: "11111111-2222-3333-8444-555555555555",
        },
      });

      expect(response.statusCode).toBe(202);
      expect(createdJobs[0]).not.toHaveProperty("sessionId");
      expect(createdJobs[0]).not.toHaveProperty("threadId");
    } finally {
      await app.close();
    }
  });

  it("会话 id 口径同 run 路径：非空字符串即收，空串才拒（400）", async () => {
    const { app, createdJobs } = buildGenerateApp();
    try {
      // Code 模式的会话 id 由客户端自造，不保证是 uuid——按 uuid 校验会挡掉合法值
      const accepted = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload: {
          prompt: "一只猫在跑",
          model: "seedance-1-0-pro-250528",
          providerInstanceId: "11111111-2222-3333-8444-555555555555",
          sessionId: "client-made-session",
        },
      });
      expect(accepted.statusCode).toBe(202);
      expect(createdJobs[0]?.sessionId).toBe("client-made-session");

      const rejected = await app.inject({
        method: "POST",
        url: "/api/agent/generate-video",
        payload: { prompt: "一只猫在跑", sessionId: "" },
      });
      expect(rejected.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("generate-image 单独透传 maskUrl 到 mask_url 与 maskFormat 到 mask_format，不混入 input_images", async () => {
    const { app, createdJobs } = buildGenerateApp();
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        payload: {
          prompt: "替换背景",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
          inputImages: ["https://cdn.example.test/base.png"],
          maskUrl: "https://cdn.example.test/mask.png",
          maskFormat: "canvas-strokes",
        },
      });
      expect(response.statusCode).toBe(202);
      expect(createdJobs[0]).toMatchObject({
        payload: {
          input_images: ["https://cdn.example.test/base.png"],
          mask_url: "https://cdn.example.test/mask.png",
          mask_format: "canvas-strokes",
        },
      });
    } finally {
      await app.close();
    }
  });

  it("携带 X-KenFut-Rpc-Grant 时使用原 Run 冻结代际，Run 中止或代际变更后拒绝受理", async () => {
    const createdJobs: Array<Record<string, unknown>> = [];
    const localInstance = createRuntimeTestInstance(ACTOR.instanceId);
    const taskId = "44444444-4444-4444-8444-444444444444";
    let generation = 1;
    const scopes = createExecutionScopes({
      localInstance,
      repository: {
        load: async () => ({
          preset: "design",
          branchGeneration: 1,
          state: "ready",
          scope: {
            instanceId: ACTOR.instanceId,
            projectId: "55555555-5555-4555-8555-555555555555",
            taskId,
            generation,
            rootDirectory: realpathSync(tmpdir()),
            additionalDirectories: [],
            sandboxMode: "workspace-write",
          },
        }),
      },
    });
    let runActive = true;
    const rpcGrantRegistry = createCanvasRpcGrantRegistry({
      executionScopes: scopes,
      isRunActive: () => runActive,
    });
    const scopeHandle = await scopes.openTask(ACTOR, taskId);
    const issued = rpcGrantRegistry.issue({
      actor: ACTOR,
      instanceId: ACTOR.instanceId,
      scopeHandle,
      runId: "run-frozen-1",
    });

    const app = Fastify();
    void registerGenerateRoutes(app, {
      localAccess: { authenticate: async () => ACTOR },
      localInstance,
      rpcGrantRegistry,
      modelProviders: {
        resolveCredentials: async () => ({
          protocol: "openai-compatible",
          apiKey: "BYOK",
          models: [],
          configRevision: 1,
        }),
      } as never,
      jobService: {
        createJobs: vi.fn(
          async (_actor: unknown, input: Record<string, unknown>) => {
            createdJobs.push(input);
            return [
              { id: "33333333-3333-4333-8333-333333333333", status: "queued" },
            ];
          },
        ),
        createJob: vi.fn(),
      } as never,
    });

    try {
      const ok = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        headers: {
          host: "127.0.0.1:3001",
          [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId,
        },
        payload: {
          prompt: "画一只猫",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
        },
      });
      expect(ok.statusCode).toBe(202);
      expect(createdJobs[0]).toMatchObject({
        sessionId: taskId,
        runId: "run-frozen-1",
        expectedScopeGeneration: 1,
        expectedBranchGeneration: 1,
        requestOrigin: "http://127.0.0.1:3001",
      });
      expect(createdJobs[0]?.interactiveRequest).toBeUndefined();

      // 请求体 sessionId 与授权 taskId 不一致时返回 403
      const mismatched = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          prompt: "画一只猫",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
          sessionId: "99999999-9999-4999-8999-999999999999",
        },
      });
      expect(mismatched.statusCode).toBe(403);
      expect(mismatched.json().error.code).toBe("rpc_grant_forbidden");

      // Task 授权代际变化后被拒绝
      generation = 2;
      const stale = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          prompt: "画一只猫",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
        },
      });
      expect(stale.statusCode).toBe(409);
      expect(stale.json().error.code).toBe("rpc_grant_stale");

      // Run 停止后被拒绝
      generation = 1;
      runActive = false;
      const stopped = await app.inject({
        method: "POST",
        url: "/api/agent/generate-image",
        headers: { [CANVAS_RPC_GRANT_HEADER]: issued.grant.grantId },
        payload: {
          prompt: "画一只猫",
          model: "image",
          providerInstanceId: "11111111-2222-4333-8444-555555555555",
        },
      });
      expect(stopped.statusCode).toBe(409);
      expect(stopped.json().error.code).toBe("rpc_grant_run_aborted");
    } finally {
      issued.revoke();
      await app.close();
    }
  });

  it("/api/image-models 与 /api/video-models 暴露已启用媒体驱动模型及参数 schema", async () => {
    const app = Fastify();
    const installedDrivers = [
      {
        id: "seedream-driver",
        installationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        enabled: true,
        generation: 1,
        revision: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        currentVersion: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          installationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          generation: 1,
          revision: 1,
          sourceDigest: "a".repeat(64),
          compiledDigest: "b".repeat(64),
          sourceBytes: 256,
          methods: ["submit", "query"],
          approvedOrigins: ["https://driver.example.test"],
          createdAt: "2026-01-01T00:00:00.000Z",
          manifest: {
            apiVersion: 1,
            id: "seedream-driver",
            version: "1.0.0",
            name: "Seedream 驱动",
            origins: ["https://driver.example.test"],
            connectionFields: [],
            models: [
              {
                id: "sd-img",
                name: "SD 图片",
                capability: "image" as const,
                execution: "async" as const,
                parameters: [
                  {
                    key: "cfg",
                    label: "CFG",
                    type: "number" as const,
                    required: false,
                    default: 7,
                  },
                ],
              },
              {
                id: "sd-vid",
                name: "SD 视频",
                capability: "video" as const,
                execution: "async" as const,
                videoGeneration: { referenceImages: 1, audio: true },
                parameters: [
                  {
                    key: "fps",
                    label: "FPS",
                    type: "number" as const,
                    required: false,
                    default: 24,
                  },
                ],
              },
            ],
          },
        },
      },
      {
        id: "disabled-driver",
        installationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        enabled: false,
        generation: 1,
        revision: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        currentVersion: {
          id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
          installationId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          generation: 1,
          revision: 1,
          sourceDigest: "c".repeat(64),
          compiledDigest: "d".repeat(64),
          sourceBytes: 128,
          methods: ["submit"],
          approvedOrigins: ["https://disabled.example.test"],
          createdAt: "2026-01-01T00:00:00.000Z",
          manifest: {
            apiVersion: 1,
            id: "disabled-driver",
            version: "1.0.0",
            name: "停用驱动",
            origins: ["https://disabled.example.test"],
            connectionFields: [],
            models: [
              {
                id: "off-img",
                name: "Off",
                capability: "image" as const,
                execution: "sync" as const,
                parameters: [],
              },
            ],
          },
        },
      },
    ];
    const localAccess = { authenticate: async () => ACTOR };
    const modelCatalog = { listCatalog: async () => [] } as never;
    const mediaDrivers = { listEnabled: async () => installedDrivers as never };

    await registerImageModelRoutes(app, {
      localAccess,
      modelCatalog,
      mediaDrivers,
    });
    await registerVideoModelRoutes(app, {
      localAccess,
      modelCatalog,
      mediaDrivers,
    });

    try {
      const imgRes = await app.inject({
        method: "GET",
        url: "/api/image-models",
      });
      expect(imgRes.statusCode).toBe(200);
      expect(imgRes.json().models).toHaveLength(1);
      expect(imgRes.json().models[0]).toMatchObject({
        id: "driver:seedream-driver:sd-img",
        source: "driver",
        mediaDriverId: "seedream-driver",
        modelId: "sd-img",
        parameters: [{ key: "cfg", label: "CFG", type: "number", default: 7 }],
      });

      const vidRes = await app.inject({
        method: "GET",
        url: "/api/video-models",
      });
      expect(vidRes.statusCode).toBe(200);
      expect(vidRes.json().models).toHaveLength(1);
      expect(vidRes.json().models[0]).toMatchObject({
        id: "driver:seedream-driver:sd-vid",
        source: "driver",
        mediaDriverId: "seedream-driver",
        modelId: "sd-vid",
        capabilities: { textToVideo: true, imageToVideo: true, audio: true },
        parameters: [{ key: "fps", label: "FPS", type: "number", default: 24 }],
      });
    } finally {
      await app.close();
    }
  });
});

describe("单轮文本补全：POST /api/generate/text", () => {
  const PROVIDER_ID = "11111111-2222-4333-8444-555555555555";

  function buildTextApp(options?: {
    authenticated?: boolean;
    defaultModel?: string;
    catalogEntries?: Array<{
      id: string;
      name: string;
      capability: "chat" | "image" | "video";
      provider: {
        instanceId: string;
        name: string;
        protocol: "openai-compatible";
        scope: "local";
      };
      model: {
        id: string;
        name: string;
        capability: "chat" | "image" | "video";
      };
    }>;
  }) {
    const localInstance = createRuntimeTestInstance(ACTOR.instanceId);
    const app = Fastify();
    const entries = options?.catalogEntries ?? [
      {
        id: "gpt-test-mini",
        name: "GPT Test Mini",
        capability: "chat" as const,
        provider: {
          instanceId: PROVIDER_ID,
          name: "测试供应商",
          protocol: "openai-compatible" as const,
          scope: "local" as const,
        },
        model: {
          id: "gpt-test-mini",
          name: "GPT Test Mini",
          capability: "chat" as const,
        },
      },
    ];
    void registerGenerateRoutes(app, {
      localAccess: {
        authenticate: async () =>
          options?.authenticated === false ? null : ACTOR,
      },
      localInstance,
      modelCatalog: {
        listCatalog: async () => entries as never,
      },
      settings: {
        getInstanceSettings: async () =>
          ({
            defaultModel: options?.defaultModel ?? "",
          }) as never,
      },
      modelProviders: {
        resolveCredentials: async () => ({
          instanceId: PROVIDER_ID,
          name: "测试供应商",
          protocol: "openai-compatible",
          baseUrl: "https://llm.example.test/v1",
          apiKey: "TEST_TOKEN",
          models: [
            { id: "gpt-test-mini", name: "GPT Test Mini", capability: "chat" },
          ],
          configRevision: 1,
        }),
      } as never,
    });
    return { app };
  }

  it("未鉴权请求返回 401", async () => {
    const { app } = buildTextApp({ authenticated: false });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/generate/text",
        payload: { prompt: "润色一下雨夜街道" },
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("unauthorized");
    } finally {
      await app.close();
    }
  });

  it("无可用文本模型时 Fail-Loud 返回 503", async () => {
    const { app } = buildTextApp({ catalogEntries: [] });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/generate/text",
        payload: { prompt: "拆解这段剧本" },
      });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe("text_model_unavailable");
      expect(response.json().error.message).toContain("文本模型");
    } finally {
      await app.close();
    }
  });

  it("复用 BYOK 聊天模型返回单轮补全文本", async () => {
    const { app } = buildTextApp();
    let capturedBody: Record<string, unknown> | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<
          string,
          unknown
        >;
        return Response.json({
          id: "chatcmpl-test-1",
          object: "chat.completion",
          created: 1700000000,
          model: "gpt-test-mini",
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "低机位雨夜霓虹街道，保留 {{ref 1}}",
              },
              finish_reason: "stop",
            },
          ],
          usage: {
            prompt_tokens: 12,
            completion_tokens: 18,
            total_tokens: 30,
          },
        });
      }),
    );
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/generate/text",
        payload: {
          prompt: "雨夜街道 {{ref 1}}",
          systemPrompt: "请润色提示词",
        },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        text: "低机位雨夜霓虹街道，保留 {{ref 1}}",
        model: "gpt-test-mini",
      });
      expect(capturedBody).toMatchObject({
        model: "gpt-test-mini",
        stream: false,
      });
    } finally {
      vi.unstubAllGlobals();
      await app.close();
    }
  });
});
