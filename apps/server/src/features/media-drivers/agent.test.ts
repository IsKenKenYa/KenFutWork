import { describe, expect, it, vi } from "vitest";
import type {
  LlmClient,
  LlmCompletionResult,
  LlmStreamEvent,
} from "../../providers/llm/types.js";
import type { LocalActor } from "../local-instance/types.js";
import type { MediaDriverAgentBrowser } from "./agent.js";
import {
  fetchMediaDriverFromUrl,
  type MediaDriverAgentStreamEvent,
  runMediaDriverAgentChat,
} from "./agent.js";
import { previewMediaDriverSource } from "./preview.js";

const VALID_DRIVER = `export const manifest = {
  apiVersion: 1,
  id: "relay-gpt-image",
  version: "1.0.0",
  name: "中转 GPT Image",
  origins: ["https://relay.example.test"],
  connectionFields: [{ key: "apiKey", label: "API Key", secret: true, required: true }],
  models: [{ id: "gpt-image-1", name: "GPT Image 1", capability: "image", execution: "sync", parameters: [] }],
};
export async function submit() {
  return { state: "succeeded", outputs: [{ kind: "image", url: "https://relay.example.test/out.png", mimeType: "image/png" }] };
}`;

const ACTOR: LocalActor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "22222222-2222-4222-8222-222222222222",
};

const PUBLIC_RESOLVER = async (host: string) =>
  host === "rebind.example.test" ? ["127.0.0.1"] : ["93.184.216.34"];

describe("media-drivers agent & url fetcher", () => {
  it("从直链下载 .ts 驱动源码，并拦截内网/重定向/HTML 网页与超限流", async () => {
    const ok = await fetchMediaDriverFromUrl(
      "https://drivers.example.test/custom/relay.ts",
      1024 * 1024,
      async () =>
        new Response(VALID_DRIVER, {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      PUBLIC_RESOLVER,
    );
    expect(ok.fileName).toBe("relay.ts");
    expect(ok.source).toContain("relay-gpt-image");

    // 放行本机代理 TUN Fake-IP（Clash/Mihomo/Surge 的 198.18.0.0/15 与 2001:2::/48）解析的公网域名，同时继续拦截直接访问裸 Fake-IP。
    const viaFakeIp = await fetchMediaDriverFromUrl(
      "https://ai-space.example.test/driver.ts",
      1024 * 1024,
      async () =>
        new Response(VALID_DRIVER, {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
      async () => ["198.18.0.228", "2001:2::7f"],
    );
    expect(viaFakeIp.source).toContain("relay-gpt-image");

    await expect(
      fetchMediaDriverFromUrl(
        "http://198.18.0.228/driver.ts",
        1024 * 1024,
        async () => new Response(VALID_DRIVER, { status: 200 }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("内网");

    await expect(
      fetchMediaDriverFromUrl(
        "http://127.0.0.1:3001/secret.ts",
        1024 * 1024,
        async () => new Response(VALID_DRIVER, { status: 200 }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("内网");

    await expect(
      fetchMediaDriverFromUrl(
        "https://rebind.example.test/driver.ts",
        1024 * 1024,
        async () => new Response(VALID_DRIVER, { status: 200 }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("内网或回环");

    await expect(
      fetchMediaDriverFromUrl(
        "https://drivers.example.test/redirect-evil.ts",
        1024 * 1024,
        async () =>
          new Response(null, {
            status: 302,
            headers: { location: "http://10.0.0.1/internal.ts" },
          }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("内网");

    await expect(
      fetchMediaDriverFromUrl(
        "https://relay.example.test/docs",
        1024 * 1024,
        async () =>
          new Response("<!DOCTYPE html><html><body>Login</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("网页");

    let cancelled = false;
    const oversizedStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      fetchMediaDriverFromUrl(
        "https://drivers.example.test/big.ts",
        10,
        async () => new Response(oversizedStream, { status: 200 }),
        PUBLIC_RESOLVER,
      ),
    ).rejects.toThrow("大小限制");
    expect(cancelled).toBe(true);
  });

  it("独立 Agent 读取接口文档并在 submitDriver 失败后自动修复重新提交", async () => {
    const responses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "fetchDocUrl",
              arguments: { url: "https://docs.example.test/gpt-image.md" },
            },
          ],
        },
      },
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 20, outputTokens: 20 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-2",
              name: "submitDriver",
              arguments: {
                source: "export const manifest = { apiVersion: 2 };",
              },
            },
          ],
        },
      },
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 30, outputTokens: 30 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-3",
              name: "submitDriver",
              arguments: { source: VALID_DRIVER },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 40, outputTokens: 15 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "text",
              text: "驱动文件已通过静态检查，可在右侧查看并点击使用此代码。",
            },
          ],
        },
      },
    ];
    let turn = 0;
    let capturedToolResult = "";
    const fakeLlm: LlmClient = {
      protocol: "openai-compatible",
      model: "gpt-4.1",
      async *stream() {},
      async complete(req) {
        for (const msg of req.messages) {
          if (
            msg.role === "toolResult" &&
            msg.name === "fetchDocUrl" &&
            typeof msg.content === "string"
          ) {
            capturedToolResult = msg.content;
          }
        }
        const next = responses[turn++];
        if (!next) throw new Error("unexpected extra LLM round");
        return next;
      },
    };

    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [
          {
            role: "user",
            content: "帮我接入 https://docs.example.test/gpt-image.md",
          },
        ],
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      llmFactory: () => fakeLlm,
      fetchFn: async () =>
        new Response(
          "<html><body><script>ignore()</script><pre>{&#34;model&#34;:&#x22;gpt-image-1&#x22;}</pre></body></html>",
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        ),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(capturedToolResult).toContain('{"model":"gpt-image-1"}');
    expect(capturedToolResult).not.toContain("ignore()");

    expect(result.reply).toContain("静态检查");
    expect(result.generatedSource).toBe(VALID_DRIVER);
    expect(result.preview?.manifest.id).toBe("relay-gpt-image");
    expect(
      result.toolEvents.map((item) => `${item.name}:${item.status}`),
    ).toEqual([
      "fetchDocUrl:success",
      "submitDriver:error",
      "submitDriver:success",
    ]);
  });

  it("修改已有驱动时拒绝篡改 manifest.id 并支持 readDriverSource", async () => {
    const responses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-read",
              name: "readDriverSource",
              arguments: {},
            },
            {
              type: "toolCall",
              id: "call-submit",
              name: "submitDriver",
              arguments: { source: VALID_DRIVER },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 15, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text: "ID 不一致，已停止提交。" }],
        },
      },
    ];
    let turn = 0;
    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [{ role: "user", content: "把名字改一下" }],
        editingDriverId: "original-driver-id",
        currentSource: VALID_DRIVER.replace(
          "relay-gpt-image",
          "original-driver-id",
        ),
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      llmFactory: () => ({
        protocol: "openai-compatible",
        model: "gpt-4.1",
        async *stream() {},
        async complete() {
          const next = responses[turn++];
          if (!next) throw new Error("unexpected extra LLM round");
          return next;
        },
      }),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(result.generatedSource).toBeUndefined();
    expect(result.toolEvents).toEqual([
      {
        name: "readDriverSource",
        status: "success",
        summary: "已读取当前驱动源码",
      },
      {
        name: "submitDriver",
        status: "error",
        summary: expect.stringContaining("original-driver-id"),
      },
    ]);
  });

  it("拒绝调用已停用或非对话模型", async () => {
    await expect(
      runMediaDriverAgentChat({
        actor: ACTOR,
        input: {
          providerId: "33333333-3333-4333-8333-333333333333",
          modelId: "disabled-model",
          messages: [{ role: "user", content: "你好" }],
        },
        modelProviders: {
          async resolveCredentials() {
            return {
              instanceId: "33333333-3333-4333-8333-333333333333",
              name: "Test LLM",
              protocol: "openai-compatible",
              baseUrl: "https://llm.example.test/v1",
              apiKey: "TEST_TOKEN",
              models: [
                {
                  id: "disabled-model",
                  name: "Disabled",
                  capability: "chat",
                  enabled: false,
                },
              ],
              configRevision: 1,
            };
          },
        },
        mediaDrivers: {
          async preview(_actor, source) {
            return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
          },
        },
        resolveHost: PUBLIC_RESOLVER,
      }),
    ).rejects.toThrow("停用或不支持对话");
  });

  it("fetchDocUrl 遇到 JS 壳页面时自动切到内置 CDP 浏览器渲染并回传 docContext", async () => {
    let connected = false;
    const cdpNavigate = vi.fn(async (url: string) => ({
      url,
      title: "Apifox 视频生成接口",
      text: "POST https://relay.example.test/v1/video/generations\nAuthorization: Bearer <apiKey>",
      elements: [{ tag: "a", text: "查询任务接口", hint: 'a[href="#query"]' }],
    }));
    const connectedStatus = {
      status: "connected" as const,
      browser: "chrome",
      port: 9222,
      tabs: 1,
      currentUrl: "https://apifox.example.test/doc",
      owned: true,
      headless: true,
    };
    const fakeBrowser: MediaDriverAgentBrowser = {
      cdp: {
        status: () =>
          connected ? connectedStatus : { status: "disconnected" as const },
        connect: vi.fn(async () => {
          connected = true;
          return connectedStatus;
        }),
        navigate: cdpNavigate,
        snapshot: vi.fn(async () => ({
          url: "https://apifox.example.test/doc#query",
          title: "查询任务接口",
          text: "GET https://relay.example.test/v1/video/tasks/{id}",
          elements: [],
        })),
        click: vi.fn(async () => undefined),
        scroll: vi.fn(async () => ({
          scrollX: 0,
          scrollY: 600,
          detail: "scrolled",
        })),
        wait: vi.fn(async () => ({ waitedMs: 800, detail: "waited" })),
      },
    };

    const responses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-fetch-spa",
              name: "fetchDocUrl",
              arguments: { url: "https://apifox.example.test/doc" },
            },
          ],
        },
      },
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 20, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-click",
              name: "browser_click",
              arguments: { selector: 'a[href="#query"]' },
            },
            {
              type: "toolCall",
              id: "call-search",
              name: "web_search",
              arguments: { query: "relay.example.test video api" },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 30, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            { type: "text", text: "已通过浏览器查阅接口并搜索补充资料。" },
          ],
        },
      },
    ];
    let turn = 0;
    const webSearch = vi.fn(async (q: string) => `搜索结果：${q}`);

    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [
          { role: "user", content: "看看 https://apifox.example.test/doc" },
        ],
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      browser: fakeBrowser,
      webSearch,
      llmFactory: () => ({
        protocol: "openai-compatible",
        model: "gpt-4.1",
        async *stream() {},
        async complete() {
          const next = responses[turn++];
          if (!next) throw new Error("unexpected extra LLM round");
          return next;
        },
      }),
      fetchFn: async () =>
        new Response(
          '<!DOCTYPE html><html><body><div id="root"></div><script src="/apifox.js"></script></body></html>',
          {
            status: 200,
            headers: { "content-type": "text/html" },
          },
        ),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(fakeBrowser.cdp.connect).toHaveBeenCalledWith({ headless: true });
    expect(cdpNavigate).toHaveBeenCalledWith("https://apifox.example.test/doc");
    expect(fakeBrowser.cdp.click).toHaveBeenCalledWith({
      selector: 'a[href="#query"]',
    });
    expect(webSearch).toHaveBeenCalledWith("relay.example.test video api");
    expect(result.toolEvents.map((e) => `${e.name}:${e.status}`)).toEqual([
      "fetchDocUrl:success",
      "browser_click:success",
      "web_search:success",
    ]);
    expect(result.toolEvents[0]?.summary).toContain("内置浏览器渲染");
    expect(result.docContext).toContain(
      "POST https://relay.example.test/v1/video/generations",
    );
    expect(result.docContext).toContain(
      "GET https://relay.example.test/v1/video/tasks/{id}",
    );
  });

  it("流式模式推送 delta/tool/preview 事件并把历史 docContext 注入后续轮次", async () => {
    const streamedEvents: MediaDriverAgentStreamEvent[] = [];
    let capturedDynamicContext: string | undefined;

    const fakeLlm: LlmClient = {
      protocol: "openai-compatible",
      model: "gpt-4.1",
      async complete() {
        throw new Error("stream mode should prefer llm.stream");
      },
      async *stream(req): AsyncGenerator<LlmStreamEvent> {
        capturedDynamicContext = req.dynamicSystemContext;
        if (req.messages.length === 1) {
          yield { type: "text_delta", delta: "正在校验" };
          yield {
            type: "done",
            stopReason: "tool_calls",
            usage: { inputTokens: 10, outputTokens: 10 },
            assistantMessage: {
              role: "assistant",
              content: [
                { type: "text", text: "正在校验" },
                {
                  type: "toolCall",
                  id: "call-submit",
                  name: "submitDriver",
                  arguments: { source: VALID_DRIVER },
                },
              ],
            },
          };
          return;
        }
        yield { type: "text_delta", delta: "已生成" };
        yield { type: "text_delta", delta: "可用驱动" };
        yield {
          type: "done",
          stopReason: "stop",
          usage: { inputTokens: 20, outputTokens: 10 },
          assistantMessage: {
            role: "assistant",
            content: [{ type: "text", text: "已生成可用驱动" }],
          },
        };
      },
    };

    const result = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [{ role: "user", content: "生成中转 GPT Image 驱动" }],
        docContext:
          "[已读取资料: https://docs.example.test]\nPOST /v1/images/generations",
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      llmFactory: () => fakeLlm,
      onEvent: (event) => streamedEvents.push(event),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(capturedDynamicContext).toContain("POST /v1/images/generations");
    expect(result.reply).toBe("已生成可用驱动");
    expect(result.preview?.manifest.id).toBe("relay-gpt-image");
    expect(
      streamedEvents.some((e) => e.type === "delta" && e.text === "已生成"),
    ).toBe(true);
    expect(
      streamedEvents.some((e) => e.type === "delta" && e.text === "\n\n"),
    ).toBe(true);
    expect(
      streamedEvents.some(
        (e) =>
          e.type === "tool" &&
          e.event.name === "submitDriver" &&
          e.event.status === "running",
      ),
    ).toBe(true);
    expect(streamedEvents.some((e) => e.type === "preview")).toBe(true);
  });

  it("拦截 CDP 导航后跳转到内网与未导航先 click/scroll，并支持 HTTP 403 自动切换浏览器与 AbortSignal 立即中止", async () => {
    const connectedStatus = {
      status: "connected" as const,
      browser: "chrome",
      port: 9222,
      tabs: 1,
      currentUrl: "https://docs.example.test/api",
      owned: true,
      headless: true,
    };
    const scrollFn = vi.fn(async () => ({
      scrollX: 0,
      scrollY: 500,
      detail: "scrolled",
    }));
    let snapUrl = "https://docs.example.test/api";
    const fakeBrowser: MediaDriverAgentBrowser = {
      cdp: {
        status: () => connectedStatus,
        connect: vi.fn(async () => connectedStatus),
        navigate: vi.fn(async (url: string) => {
          if (url.includes("evil-redirect")) {
            return {
              url: "http://127.0.0.1:3001/internal",
              title: "Internal",
              text: "SECRET_INTERNAL_DATA",
              elements: [],
            };
          }
          return {
            url,
            title: "Docs",
            text: "A".repeat(260),
            elements: [],
          };
        }),
        snapshot: vi.fn(async () => ({
          url: snapUrl,
          title: "Scrolled Docs",
          text: "B".repeat(300),
          elements: [],
        })),
        click: vi.fn(async () => undefined),
        scroll: scrollFn,
        wait: vi.fn(async () => ({ waitedMs: 800, detail: "waited" })),
      },
    };

    // 1. 先未导航直接 browser_scroll 被拒；导航后跳转内网被拒；HTTP 403 自动降级 CDP；随后 browser_scroll 读取长文并截断 docContext。
    const toolRoundResponses: LlmCompletionResult[] = [
      {
        stopReason: "tool_calls",
        usage: { inputTokens: 10, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "c1",
              name: "browser_scroll",
              arguments: { direction: "down" },
            },
            {
              type: "toolCall",
              id: "c2",
              name: "browser_navigate",
              arguments: { url: "https://docs.example.test/evil-redirect" },
            },
            {
              type: "toolCall",
              id: "c3",
              name: "fetchDocUrl",
              arguments: { url: "https://docs.example.test/protected" },
            },
            {
              type: "toolCall",
              id: "c4",
              name: "browser_scroll",
              arguments: { direction: "down" },
            },
          ],
        },
      },
      {
        stopReason: "stop",
        usage: { inputTokens: 20, outputTokens: 10 },
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text: "安全边界验证完成。" }],
        },
      },
    ];
    let roundIdx = 0;
    const res = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [{ role: "user", content: "读取文档" }],
        docContext: "X".repeat(23_900),
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      browser: fakeBrowser,
      llmFactory: () => ({
        protocol: "openai-compatible",
        model: "gpt-4.1",
        async *stream() {},
        async complete() {
          const next = toolRoundResponses[roundIdx++];
          if (!next) throw new Error("unexpected round");
          return next;
        },
      }),
      fetchFn: async () => new Response("Forbidden", { status: 403 }),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(res.toolEvents.map((e) => `${e.name}:${e.status}`)).toEqual([
      "browser_scroll:error",
      "browser_navigate:error",
      "fetchDocUrl:success",
      "browser_scroll:success",
    ]);
    expect(res.docContext).not.toContain("SECRET_INTERNAL_DATA");
    expect((res.docContext ?? "").length).toBeLessThanOrEqual(28_000);
    expect(scrollFn).toHaveBeenCalledTimes(1);

    // 2. AbortSignal 在流式输出中断后绝不回退调用 llm.complete()。
    const abortController = new AbortController();
    const completeSpy = vi.fn(async () => {
      throw new Error("should not fallback to complete after abort");
    });
    await expect(
      runMediaDriverAgentChat({
        actor: ACTOR,
        input: {
          providerId: "33333333-3333-4333-8333-333333333333",
          modelId: "gpt-4.1",
          messages: [{ role: "user", content: "生成驱动" }],
        },
        modelProviders: {
          async resolveCredentials() {
            return {
              instanceId: "33333333-3333-4333-8333-333333333333",
              name: "Test LLM",
              protocol: "openai-compatible",
              baseUrl: "https://llm.example.test/v1",
              apiKey: "TEST_TOKEN",
              models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
              configRevision: 1,
            };
          },
        },
        mediaDrivers: {
          async preview(_actor, source) {
            return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
          },
        },
        signal: abortController.signal,
        onEvent: () => {},
        llmFactory: () => ({
          protocol: "openai-compatible",
          model: "gpt-4.1",
          complete: completeSpy,
          async *stream(): AsyncGenerator<LlmStreamEvent> {
            yield { type: "text_delta", delta: "半截" };
            abortController.abort();
          },
        }),
        resolveHost: PUBLIC_RESOLVER,
      }),
    ).rejects.toThrow();
    expect(completeSpy).not.toHaveBeenCalled();
    snapUrl = "https://docs.example.test/api";
  });

  it("browser_click 支持直接按可见文字 text 点击侧栏目录并返回更新后的文档快照", async () => {
    const clickedTargets: Array<{
      selector?: string | undefined;
      text?: string | null | undefined;
    }> = [];
    const connectedStatus = {
      status: "connected" as const,
      browser: "chrome",
      port: 9222,
      tabs: 1,
      currentUrl: "https://docs.example.test/docs",
      owned: true,
      headless: true,
    };
    const browser: MediaDriverAgentBrowser = {
      cdp: {
        status: () => connectedStatus,
        connect: async () => connectedStatus,
        navigate: async (url) => ({
          url,
          title: "Woowu Docs",
          text: "接口目录\n创建生图任务\nSeedance 视频任务".repeat(25),
          elements: [
            {
              tag: "div",
              text: "创建生图任务",
              hint: "aside > div:nth-of-type(2)",
            },
          ],
        }),
        click: async (target) => {
          clickedTargets.push(target);
        },
        scroll: async () => ({ scrollX: 0, scrollY: 0, detail: "ok" }),
        wait: async () => ({ waitedMs: 10, detail: "ok" }),
        snapshot: async () => ({
          url: "https://docs.example.test/docs#create-image",
          title: "创建生图任务",
          text: 'POST /v1/images/generations {"model":"seedream-4","prompt":"cat"}',
          elements: [],
        }),
      },
    };

    const usage = { inputTokens: 1, outputTokens: 1 };
    const rounds: LlmCompletionResult[] = [
      {
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "nav-1",
              name: "browser_navigate",
              arguments: { url: "https://docs.example.test/docs" },
            },
          ],
        },
        stopReason: "tool_calls",
        usage,
      },
      {
        assistantMessage: {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "click-1",
              name: "browser_click",
              arguments: { text: "创建生图任务" },
            },
          ],
        },
        stopReason: "tool_calls",
        usage,
      },
      {
        assistantMessage: {
          role: "assistant",
          content: [{ type: "text", text: "已读取创建生图任务接口字段。" }],
        },
        stopReason: "stop",
        usage,
      },
    ];
    let idx = 0;
    const res = await runMediaDriverAgentChat({
      actor: ACTOR,
      input: {
        providerId: "33333333-3333-4333-8333-333333333333",
        modelId: "gpt-4.1",
        messages: [{ role: "user", content: "读取文档" }],
      },
      modelProviders: {
        async resolveCredentials() {
          return {
            instanceId: "33333333-3333-4333-8333-333333333333",
            name: "Test LLM",
            protocol: "openai-compatible",
            baseUrl: "https://llm.example.test/v1",
            apiKey: "TEST_TOKEN",
            models: [{ id: "gpt-4.1", name: "GPT-4.1", capability: "chat" }],
            configRevision: 1,
          };
        },
      },
      mediaDrivers: {
        async preview(_actor, source) {
          return previewMediaDriverSource(source, { maxBytes: 1_048_576 });
        },
      },
      browser,
      llmFactory: () => ({
        protocol: "openai-compatible",
        model: "gpt-4.1",
        async *stream() {},
        async complete() {
          const next = rounds[idx++];
          if (!next) throw new Error("unexpected round");
          return next;
        },
      }),
      resolveHost: PUBLIC_RESOLVER,
    });

    expect(clickedTargets).toEqual([{ text: "创建生图任务" }]);
    expect(res.docContext).toContain("POST /v1/images/generations");
    expect(res.toolEvents.map((e) => `${e.name}:${e.status}`)).toEqual([
      "browser_navigate:success",
      "browser_click:success",
    ]);
  });
});
