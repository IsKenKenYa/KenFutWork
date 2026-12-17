// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  detectMediaScenes,
  generateImageDirect,
  generateVideoDirect,
} from "../src/lib/server-api";

afterEach(() => vi.unstubAllGlobals());

it("图片提交携带供应商实例、原生模型及参考素材", async () => {
  const requests: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)));
    return Response.json(
      {
        request_id: "cccccccc-1111-4111-8111-111111111111",
        jobs: [
          { job_id: "dddddddd-1111-4111-8111-111111111111", status: "queued" },
        ],
      },
      { status: 202 },
    );
  });
  await generateImageDirect(null, "参考图中的猫", {
    model: "11111111-1111-4111-8111-111111111111:gpt-image-1",
    inputImages: ["https://assets.example/reference.png"],
    outputFormat: "webp",
  });
  expect(requests).toEqual([
    {
      providerInstanceId: "11111111-1111-4111-8111-111111111111",
      model: "gpt-image-1",
      prompt: "参考图中的猫",
      inputImages: ["https://assets.example/reference.png"],
      outputFormat: "webp",
    },
  ]);
});

it("视频提交保留首尾帧、音频及原生模型名中的冒号", async () => {
  let body: unknown;
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json(
      {
        request_id: "cccccccc-1111-4111-8111-111111111111",
        jobs: [
          { job_id: "dddddddd-1111-4111-8111-111111111111", status: "queued" },
        ],
      },
      { status: 202 },
    );
  });
  await generateVideoDirect(null, "首尾帧转场", {
    model: "11111111-1111-4111-8111-111111111111:owner/video:version",
    inputImages: [
      "https://assets.example/first.png",
      "https://assets.example/last.png",
    ],
    enableAudio: false,
  });
  expect(body).toMatchObject({
    providerInstanceId: "11111111-1111-4111-8111-111111111111",
    model: "owner/video:version",
    inputImages: [
      "https://assets.example/first.png",
      "https://assets.example/last.png",
    ],
    enableAudio: false,
  });
});

it("非UUID的36位前缀仍是原生模型名", async () => {
  let body: unknown;
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    body = JSON.parse(String(init.body));
    return Response.json(
      {
        request_id: "cccccccc-1111-4111-8111-111111111111",
        jobs: [
          { job_id: "dddddddd-1111-4111-8111-111111111111", status: "queued" },
        ],
      },
      { status: 202 },
    );
  });
  await generateImageDirect(null, "猫", {
    model: "------------------------------------:custom-model",
    providerInstanceId: "11111111-1111-4111-8111-111111111111",
  });
  expect(body).toMatchObject({
    model: "------------------------------------:custom-model",
  });
});

it("透传 X-KenFut-Rpc-Grant 请求头与 maskFormat 字段", async () => {
  const captured: Array<{
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  }> = [];
  vi.stubGlobal("fetch", async (url: unknown, init: RequestInit) => {
    const rawHeaders = (init.headers ?? {}) as Record<string, string>;
    captured.push({
      url: String(url),
      headers: rawHeaders,
      body: JSON.parse(String(init.body)) as Record<string, unknown>,
    });
    if (String(url).includes("/api/media-process/")) {
      return Response.json({ shots: [] }, { status: 200 });
    }
    return Response.json(
      {
        request_id: "cccccccc-1111-4111-8111-111111111111",
        jobs: [
          { job_id: "dddddddd-1111-4111-8111-111111111111", status: "queued" },
        ],
      },
      { status: 202 },
    );
  });

  await generateImageDirect(null, "局部重绘", {
    model: "11111111-1111-4111-8111-111111111111:gpt-image-1",
    maskUrl: "https://assets.example/mask.png",
    maskFormat: "canvas-strokes",
    rpcGrantId: "grant-img-1",
  });
  await generateVideoDirect(null, "镜头移动", {
    model: "11111111-1111-4111-8111-111111111111:sora-2",
    rpcGrantId: "grant-vid-1",
  });
  await detectMediaScenes(
    null,
    {
      projectId: "proj-1",
      inputPath: ".kenfutwork/canvases/c1.assets/v1/a.mp4",
      outputDir: ".kenfutwork/canvases/c1.assets/s1",
    },
    { rpcGrantId: "grant-media-1" },
  );

  expect(captured[0]?.headers["X-KenFut-Rpc-Grant"]).toBe("grant-img-1");
  expect(captured[0]?.body.maskFormat).toBe("canvas-strokes");
  expect(captured[1]?.headers["X-KenFut-Rpc-Grant"]).toBe("grant-vid-1");
  expect(captured[2]?.headers["X-KenFut-Rpc-Grant"]).toBe("grant-media-1");
});
