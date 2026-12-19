import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveInstanceImageProvider,
  resolveInstanceVideoProvider,
} from "../resolve.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openai-compatible VGM/IGM adapters with sync/async & extraBody", () => {
  it("OpenAI 兼容视频适配器支持异步提交、轮询与 extraBody 透传", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        requests.push({ url, method, body });
        if (
          url === "https://relay.example.test/v1/videos" &&
          method === "POST"
        ) {
          return Response.json({ id: "vid_task_1", status: "queued" });
        }
        if (
          url === "https://relay.example.test/v1/videos/vid_task_1" &&
          method === "GET"
        ) {
          return Response.json({
            id: "vid_task_1",
            status: "completed",
            video_url: "https://cdn.example.test/out.mp4",
          });
        }
        return Response.json({}, { status: 404 });
      }),
    );

    const provider = resolveInstanceVideoProvider("openai-compatible", {
      credentials: {
        apiKey: "TEST_TOKEN",
        baseUrl: "https://relay.example.test/v1",
      },
      models: [
        {
          id: "sora-2",
          name: "Sora 2",
          extraBody: { watermark: false, seed: 42 },
          execution: "async",
        },
      ],
    });

    const submitted = await provider.startAsync?.({
      model: "sora-2",
      prompt: "海边日出航拍",
      duration: 5,
      resolution: "1080p",
      aspectRatio: "16:9",
    });
    expect(submitted).toEqual({ providerJobId: "vid_task_1" });
    expect(requests[0]?.body).toMatchObject({
      model: "sora-2",
      prompt: "海边日出航拍",
      watermark: false,
      seed: 42,
      resolution: "1080p",
      aspect_ratio: "16:9",
    });

    const polled = await provider.pollAsync?.("vid_task_1");
    expect(polled).toEqual({
      state: "succeeded",
      videoUrl: "https://cdn.example.test/out.mp4",
    });
  });

  it("OpenAI 兼容视频适配器支持同步直出模式", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          data: [{ url: "https://cdn.example.test/sync.mp4" }],
        }),
      ),
    );

    const provider = resolveInstanceVideoProvider("openai-compatible", {
      credentials: {
        apiKey: "TEST_TOKEN",
        baseUrl: "https://relay.example.test/v1",
      },
      models: [{ id: "veo-3", name: "Veo 3", execution: "sync" }],
    });

    const video = await provider.generate({
      model: "veo-3",
      prompt: "城市夜景延时摄影",
      duration: 8,
    });
    expect(video.url).toBe("https://cdn.example.test/sync.mp4");
    expect(video.durationSeconds).toBe(8);
  });

  it("OpenAI 兼容图片适配器校验并透传模型级 extraBody", async () => {
    const capturedBodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.body && typeof init.body === "string") {
          capturedBodies.push(JSON.parse(init.body));
        }
        return Response.json({
          data: [{ url: "https://cdn.example.test/img.png" }],
        });
      }),
    );

    const provider = resolveInstanceImageProvider("openai-compatible", {
      credentials: {
        apiKey: "TEST_TOKEN",
        baseUrl: "https://relay.example.test/v1",
      },
      models: [
        {
          id: "gpt-image-1",
          name: "GPT Image 1",
          extraBody: { background: "transparent", output_compression: 85 },
        },
      ],
    });

    const img = await provider.generate({
      model: "gpt-image-1",
      prompt: "白色背景上的陶瓷杯",
    });
    expect(img.url).toBe("https://cdn.example.test/img.png");
    expect(capturedBodies[0]).toMatchObject({
      model: "gpt-image-1",
      background: "transparent",
      output_compression: 85,
    });
  });
});
