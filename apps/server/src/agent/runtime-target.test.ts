import { describe, expect, it, vi } from "vitest";
import {
  createAgentRuntimeRegistry,
  createCloudAgentTargetProvider,
  createLocalAgentTargetProvider,
} from "./runtime-target.js";

describe("runtime-target", () => {
  it("默认本地执行目标始终可用，registry 默认解析为 local", () => {
    const local = createLocalAgentTargetProvider();
    expect(local.isAvailable()).toBe(true);
    expect(local.describe()).toEqual({
      target: "local",
      label: "本地 Agent",
      available: true,
    });

    const registry = createAgentRuntimeRegistry();
    expect(registry.resolveTarget()).toBe("local");
    expect(registry.resolveTarget("local")).toBe("local");
    expect(registry.getRuntimeCapabilities()).toEqual({
      deploymentMode: "local",
      defaultAgentTarget: "local",
      supportedAgentTargets: ["local"],
      targets: [
        { target: "local", label: "本地 Agent", available: true },
        {
          target: "cloud",
          label: "云端 Agent",
          available: false,
          protocol: "kenfut-agent-v1",
          endpointConfigured: false,
        },
      ],
      storageDriver: "local-folder",
      cloudAgentConfigured: false,
    });
  });

  it("云端未配置时 Fail-Loud：不可用、拒绝 resolve 与远程派发", async () => {
    const cloud = createCloudAgentTargetProvider({ endpointUrl: "   " });
    expect(cloud.isAvailable()).toBe(false);
    expect(cloud.describe()).toEqual({
      target: "cloud",
      label: "云端 Agent",
      available: false,
      protocol: "kenfut-agent-v1",
      endpointConfigured: false,
    });
    await expect(
      cloud.dispatchRemoteRun?.({ prompt: "hello" }),
    ).rejects.toThrow("尚未配置 endpointUrl");

    const registry = createAgentRuntimeRegistry({ cloud });
    expect(() => registry.resolveTarget("cloud")).toThrow(
      "云端 Agent 尚未配置",
    );
  });

  it("拒绝非法 endpointUrl 与非 http/https 协议与无效超时", () => {
    expect(() =>
      createCloudAgentTargetProvider({ endpointUrl: "not-a-url" }),
    ).toThrow("不是合法 URL");
    expect(() =>
      createCloudAgentTargetProvider({ endpointUrl: "ftp://example.test/run" }),
    ).toThrow("仅支持 http 或 https 协议");
    expect(() =>
      createCloudAgentTargetProvider({
        endpointUrl: "https://example.test/run",
        timeoutMs: 0,
      }),
    ).toThrow("timeoutMs 必须是正数");
  });

  it("已配置云端目标时携带 Bearer 凭据调用 fetchImpl 并解析响应", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (url, init) => {
      expect(url).toBe("https://example.test/agent/run");
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      expect(headers.get("content-type")).toBe("application/json");
      expect(headers.get("authorization")).toBe("Bearer TEST_TOKEN");
      expect(JSON.parse(String(init?.body))).toEqual({
        protocol: "openai-responses",
        prompt: "生成摘要",
        sessionId: "s-1",
        projectId: "p-1",
        canvasId: "c-1",
        model: "test-model",
        metadata: { source: "unit-test" },
      });
      return new Response(
        JSON.stringify({
          runId: "run-123",
          status: "completed",
          outputText: "已完成",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      );
    });

    const cloud = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      apiKey: "TEST_TOKEN",
      protocol: "openai-responses",
      fetchImpl,
    });
    const registry = createAgentRuntimeRegistry({
      deploymentMode: "cloud",
      storageDriver: "cloud-object",
      cloud,
    });

    expect(registry.resolveTarget("cloud")).toBe("cloud");
    expect(registry.getRuntimeCapabilities()).toEqual({
      deploymentMode: "cloud",
      defaultAgentTarget: "cloud",
      supportedAgentTargets: ["local", "cloud"],
      targets: [
        { target: "local", label: "本地 Agent", available: true },
        {
          target: "cloud",
          label: "云端 Agent",
          available: true,
          protocol: "openai-responses",
          endpointConfigured: true,
        },
      ],
      storageDriver: "cloud-object",
      cloudAgentConfigured: true,
    });

    const result = await cloud.dispatchRemoteRun?.({
      prompt: "生成摘要",
      sessionId: "s-1",
      projectId: "p-1",
      canvasId: "c-1",
      model: "test-model",
      metadata: { source: "unit-test" },
    });
    expect(result).toEqual({
      runId: "run-123",
      status: "completed",
      outputText: "已完成",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("云端返回非 2xx、非法 JSON 或不符合约定结构时显式报错", async () => {
    const httpErrorProvider = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      fetchImpl: async () => new Response("gateway down", { status: 502 }),
    });
    await expect(
      httpErrorProvider.dispatchRemoteRun?.({ prompt: "ping" }),
    ).rejects.toThrow("HTTP 502");

    const invalidJsonProvider = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      fetchImpl: async () => new Response("not-json", { status: 200 }),
    });
    await expect(
      invalidJsonProvider.dispatchRemoteRun?.({ prompt: "ping" }),
    ).rejects.toThrow("不是合法 JSON");

    const invalidShapeProvider = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      fetchImpl: async () =>
        new Response(JSON.stringify({ runId: "", status: "unknown" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    await expect(
      invalidShapeProvider.dispatchRemoteRun?.({ prompt: "ping" }),
    ).rejects.toThrow("响应结构不符合约定");
  });

  it("云端请求超时与外部 AbortSignal 取消均显式失败", async () => {
    const timeoutProvider = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      timeoutMs: 25,
      fetchImpl: async (_url, init) =>
        await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(init.signal?.reason ?? new Error("aborted")),
            { once: true },
          );
        }),
    });
    await expect(
      timeoutProvider.dispatchRemoteRun?.({ prompt: "slow" }),
    ).rejects.toThrow("请求超时");

    const externalController = new AbortController();
    externalController.abort(new Error("用户取消"));
    const cancelProvider = createCloudAgentTargetProvider({
      endpointUrl: "https://example.test/agent/run",
      fetchImpl: async (_url, init) => {
        if (init?.signal?.aborted) {
          throw init.signal.reason;
        }
        return new Response(
          JSON.stringify({ runId: "r-1", status: "accepted" }),
          { status: 200 },
        );
      },
    });
    await expect(
      cancelProvider.dispatchRemoteRun?.({
        prompt: "cancelled",
        signal: externalController.signal,
      }),
    ).rejects.toThrow("用户取消");
  });
});
