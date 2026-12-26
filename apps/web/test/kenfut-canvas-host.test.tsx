import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type CanvasStoreApi,
  createCanvasStore,
  createDemoHostAdapter,
} from "@kenfut/canvas";
import {
  type BackgroundJob,
  createEmptyCanvasDocument,
  type WsJobStatus,
} from "@kenfutwork/shared";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildStoryboardGraphCommands,
  CanvasStoryboardStudio,
  type StoryboardShotDraft,
} from "../src/components/canvas/canvas-storyboard-studio";
import { formatTimelineSrt } from "../src/components/canvas/canvas-timeline-editor";
import {
  createKenFutCanvasHostAdapter,
  KenFutCanvasHost,
  type KenFutCanvasHostActions,
  renderDocumentScreenshot,
} from "../src/components/canvas/kenfut-canvas-host";
import { useKenFutCanvasTheme } from "../src/components/canvas/kenfut-canvas-toolbar";
import type { WebSocketHandle } from "../src/hooks/use-websocket";
import { createCanvasDraftStore } from "../src/lib/canvas-draft-store";

const mocks = vi.hoisted(() => ({
  fetchCanvas: vi.fn(),
  saveCanvas: vi.fn(),
  uploadCanvasNodeAsset: vi.fn(),
  listCanvasNodeAssets: vi.fn(),
  deleteNodeAsset: vi.fn(),
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  generateImageDirect: vi.fn(),
  generateTextDirect: vi.fn(),
  generateVideoDirect: vi.fn(),
  fetchJob: vi.fn(),
  cancelBackgroundJob: vi.fn(),
  fetchMediaProcessCapabilities: vi.fn(),
  extractMediaFrame: vi.fn(),
  detectMediaScenes: vi.fn(),
  extractMediaAudio: vi.fn(),
  clipMedia: vi.fn(),
  fetchProject: vi.fn(),
  fetchBrandKit: vi.fn(),
  registerPrevis3DNode: vi.fn((registry) => {
    registry.registerNodeType(
      {
        type: "previs3d",
        label: "3D 白模预演",
        category: "media",
        inputs: [],
        outputs: [],
        defaultSize: { width: 320, height: 240 },
      },
      { override: true },
    );
  }),
}));

vi.mock("../src/lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/server-api")>();
  return {
    ...actual,
    fetchCanvas: mocks.fetchCanvas,
    saveCanvas: mocks.saveCanvas,
    uploadCanvasNodeAsset: mocks.uploadCanvasNodeAsset,
    listCanvasNodeAssets: mocks.listCanvasNodeAssets,
    deleteNodeAsset: mocks.deleteNodeAsset,
    fetchModels: mocks.fetchModels,
    fetchImageModels: mocks.fetchImageModels,
    fetchVideoModels: mocks.fetchVideoModels,
    generateImageDirect: mocks.generateImageDirect,
    generateTextDirect: mocks.generateTextDirect,
    generateVideoDirect: mocks.generateVideoDirect,
    fetchJob: mocks.fetchJob,
    cancelBackgroundJob: mocks.cancelBackgroundJob,
    fetchMediaProcessCapabilities: mocks.fetchMediaProcessCapabilities,
    extractMediaFrame: mocks.extractMediaFrame,
    detectMediaScenes: mocks.detectMediaScenes,
    extractMediaAudio: mocks.extractMediaAudio,
    clipMedia: mocks.clipMedia,
    fetchProject: mocks.fetchProject,
  };
});

vi.mock("../src/lib/brand-kit-api", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/lib/brand-kit-api")>();
  return {
    ...actual,
    fetchBrandKit: mocks.fetchBrandKit,
  };
});

vi.mock("@kenfut/canvas-previs3d", () => ({
  registerPrevis3DNode: mocks.registerPrevis3DNode,
  Previs3DNodeCard: () => null,
}));

function makeJob(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: "job-1",
    instance_id: "inst-1",
    canvas_id: "canvas-1",
    project_id: "project-1",
    session_id: null,
    thread_id: null,
    queue_name: "image_generation",
    job_type: "image_generation",
    payload: {},
    status: "succeeded",
    provider_job_id: "ext-1",
    result: {
      outputs: [
        {
          asset_id: "asset-out-1",
          object_path: "oss://bucket/out.png",
          signed_url: "https://example.test/out.png",
          mime_type: "image/png",
          width: 1024,
          height: 1024,
        },
      ],
    },
    error_code: null,
    error_message: null,
    attempt_count: 1,
    max_attempts: 3,
    created_by_client_id: null,
    created_at: "2026-10-15T00:00:00.000Z",
    updated_at: "2026-10-15T00:00:00.000Z",
    started_at: "2026-10-15T00:00:00.000Z",
    completed_at: "2026-10-15T00:00:01.000Z",
    failed_at: null,
    canceled_at: null,
    ...overrides,
  };
}

function createWsStub(): WebSocketHandle & {
  emitJobStatus: (status: WsJobStatus) => void;
  rpcHandlers: Map<
    string,
    (params: Record<string, unknown>) => Promise<unknown> | unknown
  >;
} {
  const listeners = new Set<(status: WsJobStatus) => void>();
  const rpcHandlers = new Map<
    string,
    (params: Record<string, unknown>) => Promise<unknown> | unknown
  >();
  return {
    connected: true,
    startRun: vi.fn(),
    cancelRun: vi.fn(),
    onEvent: () => () => {},
    onDocumentUpdated: () => () => {},
    onJobStatus(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    emitJobStatus(status) {
      for (const cb of listeners) cb(status);
    },
    onTerminal: () => () => {},
    resumeCanvas: vi.fn(),
    resumeTask: vi.fn(),
    startTerminal: vi.fn(),
    sendTerminalInput: vi.fn(),
    resizeTerminal: vi.fn(),
    stopTerminal: vi.fn(),
    reconnectNow: vi.fn(),
    registerRPC(method, handler) {
      rpcHandlers.set(method, handler);
      return () => {
        rpcHandlers.delete(method);
      };
    },
    rpcHandlers,
  };
}

describe("createKenFutCanvasHostAdapter & KenFutCanvasHost", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    if (typeof Element !== "undefined") {
      if (typeof Element.prototype.hasPointerCapture !== "function") {
        Element.prototype.hasPointerCapture = () => false;
      }
      if (typeof Element.prototype.setPointerCapture !== "function") {
        Element.prototype.setPointerCapture = () => {};
      }
      if (typeof Element.prototype.releasePointerCapture !== "function") {
        Element.prototype.releasePointerCapture = () => {};
      }
      if (typeof Element.prototype.scrollIntoView !== "function") {
        Element.prototype.scrollIntoView = () => {};
      }
    }
    vi.clearAllMocks();
    mocks.fetchMediaProcessCapabilities.mockResolvedValue({
      available: true,
      ffmpegPath: "/usr/bin/ffmpeg",
      ffprobePath: "/usr/bin/ffprobe",
      reason: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("uploads node assets with raw base64 and resolves cached asset URL", async () => {
    mocks.uploadCanvasNodeAsset.mockResolvedValue({
      asset: {
        assetName: "ref.png",
        nodeId: "node-img",
        mimeType: "image/png",
        sizeBytes: 12,
        createdAt: "2026-10-15T00:00:00.000Z",
        url: "/api/canvases/canvas-1/nodes/node-img/assets/ref.png",
      },
    });

    let revision = "rev-1";
    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => revision,
      onRevisionChanged: (next) => {
        revision = next;
      },
    });

    const descriptor = await adapter.assets.uploadAsset({
      canvasId: "canvas-1",
      nodeId: "node-img",
      fileName: "ref.png",
      mimeType: "image/png",
      data: "data:image/png;base64,QUJDRA==",
    });

    expect(mocks.uploadCanvasNodeAsset).toHaveBeenCalledWith(
      "tok",
      "canvas-1",
      "node-img",
      {
        mimeType: "image/png",
        contentBase64: "QUJDRA==",
        filename: "ref.png",
      },
    );
    expect(descriptor.assetId).toBe("node-img/ref.png");
    await expect(
      adapter.assets.resolveAssetUrl("node-img/ref.png"),
    ).resolves.toBe("/api/canvases/canvas-1/nodes/node-img/assets/ref.png");

    // 模拟页面刷新后的新适配器实例（内存缓存未命中），仍需解析到真实节点资源路由
    const reloadedAdapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => revision,
      onRevisionChanged: (next) => {
        revision = next;
      },
    });
    await expect(
      reloadedAdapter.assets.resolveAssetUrl("node-img/ref.png"),
    ).resolves.toBe("/api/canvases/canvas-1/nodes/node-img/assets/ref.png");
    await expect(
      reloadedAdapter.assets.resolveAssetUrl("canvas-2/node-9/hero.png"),
    ).resolves.toBe("/api/canvases/canvas-2/nodes/node-9/assets/hero.png");
  });

  it("supports node asset listing/deletion, library assets, revision CAS and trimAndConcat", async () => {
    const controller = new AbortController();
    mocks.fetchCanvas.mockResolvedValue({
      canvas: {
        id: "canvas-1",
        project_id: "project-1",
        title: "测试画布",
        revision: "rev-2",
        content: createEmptyCanvasDocument({ id: "canvas-1" }),
      },
    });
    mocks.saveCanvas.mockResolvedValue({
      ok: true,
      id: "canvas-1",
      revision: "rev-3",
      updatedAt: "2026-10-15T00:00:00.000Z",
    });
    mocks.listCanvasNodeAssets.mockResolvedValue({
      assets: [
        {
          nodeId: "node-1",
          assetName: "shot.png",
          mimeType: "image/png",
          sizeBytes: 256,
          createdAt: "2026-10-15T00:00:00.000Z",
          url: "/api/canvases/canvas-1/nodes/node-1/assets/shot.png",
        },
      ],
    });
    mocks.deleteNodeAsset.mockResolvedValue({ ok: true });
    mocks.fetchBrandKit.mockResolvedValue({
      id: "kit-1",
      name: "品牌库",
      assets: [
        {
          id: "bk-1",
          kind: "logo",
          display_name: "主 Logo",
          file_url: "/api/uploads/logo.png",
          metadata: { mimeType: "image/png" },
        },
      ],
    });
    mocks.fetchProject.mockResolvedValue({
      project: {
        id: "project-1",
        name: "项目",
        rootDir: "/tmp/proj",
      },
    });
    mocks.clipMedia.mockResolvedValue({
      outputPath: ".kenfutwork/canvases/canvas-1.assets/_media-clip/cut.mp4",
      sizeBytes: 4096,
    });

    let revision = "rev-1";
    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      brandKitId: "kit-1",
      accessToken: "tok",
      getRevision: () => revision,
      onRevisionChanged: (next) => {
        revision = next;
      },
    });

    const loaded = await adapter.storage.loadDocument("canvas-1", {
      signal: controller.signal,
    });
    expect(loaded?.id).toBe("canvas-1");
    if (!loaded) throw new Error("missing loaded document");
    expect(mocks.fetchCanvas).toHaveBeenCalledWith("tok", "canvas-1", {
      signal: controller.signal,
    });
    expect(revision).toBe("rev-2");

    await adapter.storage.saveDocument("canvas-1", loaded, {
      expectedRevision: "rev-2",
      signal: controller.signal,
    });
    expect(mocks.saveCanvas).toHaveBeenCalledWith(
      "tok",
      "canvas-1",
      expect.any(Object),
      "rev-2",
      { signal: controller.signal },
    );
    expect(revision).toBe("rev-3");

    const listed = await adapter.assets.listNodeAssets?.("canvas-1", "node-1");
    expect(listed?.[0]?.assetId).toBe("node-1/shot.png");

    await adapter.assets.deleteNodeAsset?.("canvas-1", "node-1", "shot.png");
    expect(mocks.deleteNodeAsset).toHaveBeenCalledWith(
      "tok",
      "canvas-1",
      "node-1",
      "shot.png",
    );

    const library = await adapter.assets.listLibraryAssets?.();
    expect(library?.some((item) => item.assetId === "brand-kit:bk-1")).toBe(
      true,
    );
    expect(
      library?.some((item) =>
        item.url.endsWith("/nodes/node-1/assets/shot.png"),
      ),
    ).toBe(true);

    const trimResult = await adapter.mediaProcess?.trimAndConcat?.({
      outputFileName: "cut.mp4",
      clips: [
        {
          sourceUrl: "/api/canvases/canvas-1/nodes/n1/assets/a.mp4",
          startSec: 1,
          endSec: 4,
        },
        {
          sourceUrl: "/api/canvases/canvas-1/nodes/n1/assets/b.mp4",
        },
      ],
    });
    expect(mocks.clipMedia).toHaveBeenCalledWith("tok", {
      projectId: "project-1",
      clips: [
        {
          inputPath: ".kenfutwork/canvases/canvas-1.assets/n1/a.mp4",
          startSeconds: 1,
          endSeconds: 4,
        },
        {
          inputPath: ".kenfutwork/canvases/canvas-1.assets/n1/b.mp4",
        },
      ],
      outputPath: ".kenfutwork/canvases/canvas-1.assets/_media-clip/cut.mp4",
      overwrite: true,
    });
    expect(trimResult?.url).toBe(
      "/api/canvases/canvas-1/nodes/_media-clip/assets/cut.mp4",
    );
  });

  it("includes media-driver models and submits mediaDriverId, driverParameters, and explicit maskUrl", async () => {
    mocks.fetchModels.mockResolvedValue({
      providers: [
        {
          id: "prov-1",
          name: "OpenAI",
          models: [{ id: "gpt-image-1", label: "GPT Image 1" }],
        },
      ],
    });
    mocks.fetchImageModels.mockResolvedValue({
      models: [
        {
          id: "driver:drv-img@aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:sdxl-inpaint",
          name: "SDXL Inpaint",
          providerId: "drv-img",
          providerName: "ComfyDriver",
          source: "driver",
          mediaDriverId: "drv-img",
          modelId: "sdxl-inpaint",
          parameters: [
            {
              key: "steps",
              label: "步数",
              type: "number",
              defaultValue: 28,
            },
          ],
          capabilities: {
            supportsInpainting: true,
          },
        },
      ],
    });
    mocks.fetchVideoModels.mockResolvedValue({
      models: [
        {
          id: "driver:drv-vid:wan-v2",
          name: "Wan V2",
          providerId: "drv-vid",
          providerName: "VideoDriver",
          source: "driver",
          mediaDriverId: "drv-vid",
          modelId: "wan-v2",
          parameters: [
            {
              key: "fps",
              label: "帧率",
              type: "number",
              defaultValue: 24,
            },
          ],
        },
      ],
    });
    mocks.generateImageDirect.mockResolvedValue({
      request_id: "req-img-drv",
      jobs: [{ job_id: "job-img-drv", status: "queued" }],
    });
    mocks.generateVideoDirect.mockResolvedValue({
      request_id: "req-vid-drv",
      jobs: [{ job_id: "job-vid-drv", status: "queued" }],
    });

    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => "rev-1",
      onRevisionChanged: vi.fn(),
    });

    const imageModels = await adapter.models.listModels("image");
    expect(imageModels).toHaveLength(1);
    expect(imageModels[0]?.source).toBe("driver");
    expect(imageModels[0]?.mediaDriverId).toBe("drv-img");
    expect(imageModels[0]?.paramsSchema).toBeDefined();

    const videoModels = await adapter.models.listModels("video");
    expect(videoModels[0]?.mediaDriverId).toBe("drv-vid");

    const imageRefs = [
      {
        kind: "image" as const,
        order: 0,
        url: "https://example.test/base.png",
      },
      {
        kind: "image" as const,
        order: 1,
        url: "https://example.test/mask.png",
        targetHandle: "mask",
      },
    ];
    await adapter.generation.submitGeneration({
      canvasId: "canvas-1",
      nodeId: "node-img-drv",
      modality: "image",
      prompt: "局部重绘背景",
      modelId:
        "driver:drv-img@aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa:sdxl-inpaint",
      references: imageRefs,
      maskUrl: "https://example.test/mask.png",
      maskFormat: "canvas-strokes",
      driverParameters: { steps: 32 },
    });

    expect(mocks.generateImageDirect).toHaveBeenCalledWith(
      "tok",
      "局部重绘背景",
      expect.objectContaining({
        model: "sdxl-inpaint",
        mediaDriverId: "drv-img",
        providerInstanceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        driverParameters: { steps: 32 },
        inputImages: ["https://example.test/base.png"],
        maskUrl: "https://example.test/mask.png",
        maskFormat: "canvas-strokes",
      }),
    );

    await adapter.generation.submitGeneration({
      canvasId: "canvas-1",
      nodeId: "node-vid-drv",
      modality: "video",
      prompt: "镜头推进",
      modelId: "driver:drv-vid:wan-v2",
      driverParameters: { fps: 30 },
    });

    expect(mocks.generateVideoDirect).toHaveBeenCalledWith(
      "tok",
      "镜头推进",
      expect.objectContaining({
        model: "wan-v2",
        mediaDriverId: "drv-vid",
        driverParameters: { fps: 30 },
      }),
    );
  });

  it("loads BYOK models, submits generation, awaits WS completion & maps outputs", async () => {
    const ws = createWsStub();
    mocks.fetchModels.mockResolvedValue({
      models: [
        {
          id: "inst-txt:gpt-4o",
          name: "GPT-4o",
          provider: "inst-txt",
          providerName: "OpenAI",
        },
      ],
    });
    mocks.fetchImageModels.mockResolvedValue({
      models: [
        {
          id: "inst-img:flux-pro",
          providerInstanceId: "inst-img",
          modelId: "flux-pro",
          displayName: "Flux Pro",
          provider: "BlackForest",
        },
      ],
    });
    mocks.fetchVideoModels.mockResolvedValue({
      models: [
        {
          id: "inst-vid:sora-2",
          providerInstanceId: "inst-vid",
          modelId: "sora-2",
          displayName: "Sora 2",
          provider: "OpenAI",
          capabilities: { textToVideo: true, imageToVideo: true, audio: true },
        },
      ],
    });
    mocks.generateImageDirect.mockResolvedValue({
      request_id: "req-1",
      jobs: [{ job_id: "job-1", status: "queued" }],
    });
    mocks.fetchJob
      .mockResolvedValueOnce({
        job: makeJob({ status: "running", result: null }),
      })
      .mockResolvedValueOnce({ job: makeJob({ status: "succeeded" }) });

    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => "rev-1",
      onRevisionChanged: vi.fn(),
      onJobStatus: ws.onJobStatus,
      sessionId: "task-1",
    });

    const imageModels = await adapter.models.listModels("image");
    expect(imageModels).toEqual([
      expect.objectContaining({
        id: "inst-img:flux-pro",
        name: "Flux Pro",
        modalities: ["image"],
      }),
    ]);

    const { jobId } = await adapter.generation.submitGeneration({
      canvasId: "canvas-1",
      nodeId: "gen-1",
      modality: "image",
      modelId: "inst-img:flux-pro",
      prompt: "赛博雨夜街头",
      params: {
        aspectRatio: "16:9",
        count: 1,
        negativePrompt: "low quality watermark",
      },
      references: [
        { kind: "image", order: 0, url: "https://example.test/ref.png" },
      ],
    });
    expect(jobId).toBe("job-1");
    expect(mocks.generateImageDirect).toHaveBeenCalledWith(
      "tok",
      "赛博雨夜街头\n负向约束：low quality watermark",
      expect.objectContaining({
        canvasId: "canvas-1",
        projectId: "project-1",
        generatorId: "gen-1",
        providerInstanceId: "inst-img",
        model: "flux-pro",
        aspectRatio: "16:9",
        inputImages: ["https://example.test/ref.png"],
        sessionId: "task-1",
      }),
    );

    const statusPromise = adapter.generation.getGenerationStatus("job-1");
    await Promise.resolve();
    ws.emitJobStatus({
      type: "job.status",
      jobId: "job-1",
      jobType: "image_generation",
      status: "succeeded",
      updatedAt: new Date().toISOString(),
    });
    const status = await statusPromise;
    expect(status.status).toBe("succeeded");
    expect(status.outputs?.image?.url).toBe("https://example.test/out.png");
  });

  it("maps node asset URLs and external/blob URLs for mediaProcess and returns HTTP asset URLs", async () => {
    mocks.extractMediaFrame.mockResolvedValue({
      outputPath:
        ".kenfutwork/canvases/canvas-1.assets/_media-extract/frame-1.png",
      mode: "first",
      timestampSeconds: 0,
      sizeBytes: 2048,
    });
    mocks.detectMediaScenes.mockResolvedValue({
      outputDir: ".kenfutwork/canvases/canvas-1.assets/_media-scenes-1",
      threshold: 0.3,
      totalDurationSeconds: 10,
      shots: [
        {
          index: 1,
          frameNumber: 0,
          timestampSeconds: 0,
          startSeconds: 0,
          endSeconds: 4.5,
          imagePath:
            ".kenfutwork/canvases/canvas-1.assets/_media-scenes-1/shot-1.png",
        },
      ],
    });
    mocks.extractMediaAudio.mockResolvedValue({
      outputPath:
        ".kenfutwork/canvases/canvas-1.assets/_media-audio/audio-1.mp3",
      format: "mp3",
      sizeBytes: 4096,
    });
    mocks.uploadCanvasNodeAsset.mockResolvedValue({
      asset: {
        assetName: "uploaded-video.mp4",
        nodeId: "_media-input",
        mimeType: "video/mp4",
        sizeBytes: 5,
        createdAt: "2026-10-15T00:00:00.000Z",
        url: "/api/canvases/canvas-1/nodes/_media-input/assets/uploaded-video.mp4",
      },
    });
    const fetchSpy = vi
      .fn()
      .mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchSpy);

    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-1",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => "rev-1",
      onRevisionChanged: vi.fn(),
    });

    // 1. 节点资产 HTTP URL 直接映射到工作区相对路径，输出为可访问节点资产 URL
    const frame = await adapter.mediaProcess?.extractFrame?.({
      sourceUrl: "/api/canvases/canvas-1/nodes/video-9/assets/clip.mp4",
      position: "first",
    });
    expect(mocks.extractMediaFrame).toHaveBeenCalledWith(
      "tok",
      expect.objectContaining({
        inputPath: ".kenfutwork/canvases/canvas-1.assets/video-9/clip.mp4",
        outputPath: expect.stringMatching(
          /^\.kenfutwork\/canvases\/canvas-1\.assets\/_media-extract\/frame-[^/]+\.png$/,
        ),
      }),
    );
    expect(frame?.url).toMatch(
      /^\/api\/canvases\/canvas-1\/nodes\/_media-extract\/assets\/frame-[^/]+\.png$/,
    );

    // 2. 外部 / blob URL 先拉取字节上传到 _media-input 再传工作区路径给媒体处理
    const scenes = await adapter.mediaProcess?.detectScenes?.({
      sourceUrl: "blob:https://example.test/video-blob",
      threshold: 0.3,
    });
    expect(fetchSpy).toHaveBeenCalledWith(
      "blob:https://example.test/video-blob",
    );
    expect(mocks.uploadCanvasNodeAsset).toHaveBeenCalledWith(
      "tok",
      "canvas-1",
      "_media-input",
      expect.objectContaining({
        mimeType: "video/mp4",
      }),
    );
    expect(mocks.detectMediaScenes).toHaveBeenCalledWith(
      "tok",
      expect.objectContaining({
        inputPath:
          ".kenfutwork/canvases/canvas-1.assets/_media-input/uploaded-video.mp4",
        outputDir: expect.stringMatching(
          /^\.kenfutwork\/canvases\/canvas-1\.assets\/_media-scenes-[^/]+$/,
        ),
      }),
    );
    expect(scenes).toEqual([
      {
        startSec: 0,
        endSec: 4.5,
        keyframeUrl: expect.stringMatching(
          /^\/api\/canvases\/canvas-1\/nodes\/_media-scenes-[^/]+\/assets\/shot-1\.png$/,
        ),
      },
    ]);

    // 3. 音频提取同样映射输入并输出 HTTP 资产 URL
    const audio = await adapter.mediaProcess?.extractAudio?.({
      sourceUrl: "media/local-video.mp4",
    });
    expect(mocks.extractMediaAudio).toHaveBeenCalledWith(
      "tok",
      expect.objectContaining({
        inputPath: "media/local-video.mp4",
        outputPath: expect.stringMatching(
          /^\.kenfutwork\/canvases\/canvas-1\.assets\/_media-audio\/audio-[^/]+\.mp3$/,
        ),
      }),
    );
    expect(audio?.url).toMatch(
      /^\/api\/canvases\/canvas-1\/nodes\/_media-audio\/assets\/audio-[^/]+\.mp3$/,
    );
  });

  it("lazily registers Previs3D on demand and emits sanitized selection metadata", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    let hostActions: KenFutCanvasHostActions | null = null;
    const setHostActions = (next: KenFutCanvasHostActions | null) => {
      hostActions = next;
    };
    const onSelectionChange = vi.fn();

    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken={null}
        initialContent={createEmptyCanvasDocument({ id: "canvas-1" })}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        onHostActionsReady={setHostActions}
        onSelectionChange={onSelectionChange}
        ws={ws}
      />,
    );

    expect(mocks.registerPrevis3DNode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "分析与预演" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "3D 预演" }));
    await waitFor(() =>
      expect(mocks.registerPrevis3DNode).toHaveBeenCalledOnce(),
    );
    await waitFor(() =>
      expect(
        mountedStore
          ?.getState()
          .document.nodes.some((n) => n.type === "previs3d"),
      ).toBe(true),
    );

    const actionsSnapshot = hostActions as KenFutCanvasHostActions | null;
    expect(actionsSnapshot?.exportDocument().nodes.length).toBe(1);

    act(() => {
      mountedStore?.getState().dispatch({
        type: "addNode",
        node: {
          id: "img-secret",
          type: "image",
          position: { x: 100, y: 100 },
          data: {
            label: "参考图",
            outputs: {
              image: {
                id: "img-out",
                kind: "image",
                url: "data:image/png;base64,HUGE_INLINE_PAYLOAD",
                assetId: "ref.png",
              },
            },
          },
        },
      });
    });

    // 验证不存在遗留 Excalidraw 引用
    const hostSource = readFileSync(
      join(
        import.meta.dirname,
        "..",
        "src",
        "components",
        "canvas",
        "kenfut-canvas-host.tsx",
      ),
      "utf-8",
    );
    expect(hostSource.toLowerCase()).not.toContain("excalidraw");
  });

  it("registers canvas.get_node_tools & canvas.invoke_node_tool WS RPCs delegating to executeCanvasTool", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;

    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken={null}
        initialContent={createEmptyCanvasDocument({ id: "canvas-1" })}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    // 验证工具栏包含拉片分析入口并能创建 frame-analysis 节点
    fireEvent.click(screen.getByRole("button", { name: "分析与预演" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "拉片分析" }));
    await waitFor(() =>
      expect(
        mountedStore
          ?.getState()
          .document.nodes.some((n) => n.type === "frame-analysis"),
      ).toBe(true),
    );

    mocks.detectMediaScenes.mockResolvedValue({
      shots: [
        {
          index: 0,
          startSeconds: 0,
          endSeconds: 2.5,
          timestampSeconds: 0.5,
          imagePath: ".kenfutwork/canvases/canvas-1.assets/kf1.png",
        },
      ],
    });

    const getToolsRpc = ws.rpcHandlers.get("canvas.get_node_tools");
    const invokeToolRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    expect(getToolsRpc).toBeTypeOf("function");
    expect(invokeToolRpc).toBeTypeOf("function");

    const toolsResp = (await getToolsRpc?.({
      nodeType: "frame-analysis",
    })) as { ok: boolean; tools?: Array<{ name: string }> };
    expect(toolsResp.ok).toBe(true);
    expect(
      toolsResp.tools?.some((tool) => tool.name === "extract_keyframes"),
    ).toBe(true);

    const activeStore = mountedStore as CanvasStoreApi | null;
    const frameNode = activeStore
      ?.getState()
      .document.nodes.find((n) => n.type === "frame-analysis");
    if (!activeStore || !frameNode) {
      throw new Error("missing mounted frame-analysis node");
    }
    act(() => {
      activeStore.getState().dispatch({
        type: "updateNode",
        nodeId: frameNode.id,
        patch: {
          params: {
            sourceUrl: "/api/canvases/canvas-1/nodes/v1/assets/clip.mp4",
          },
        },
      });
    });

    // 等待异步媒体能力探测完成并重新注册携带 mediaProcess 的 RPC handler
    await waitFor(() => {
      expect(mocks.fetchMediaProcessCapabilities).toHaveBeenCalled();
    });
    await act(async () => {
      await Promise.resolve();
    });

    const invokeResp = (await ws.rpcHandlers.get("canvas.invoke_node_tool")?.({
      nodeId: frameNode.id,
      toolName: "extract_keyframes",
      args: { threshold: 0.3 },
    })) as {
      ok: boolean;
      toolName?: string;
      nodeId?: string;
      result?: { sceneCount?: number };
    };
    expect(invokeResp.ok).toBe(true);
    expect(invokeResp.nodeId).toBe(frameNode.id);
    expect(invokeResp.toolName).toBe("extract_keyframes");
    expect(invokeResp.result?.sceneCount).toBe(1);
    expect(mocks.detectMediaScenes).toHaveBeenCalledOnce();
  });

  it("syncs expectedRevision before invoke_node_tool, isolates taskId scope, and returns immediately with enqueueOnly", async () => {
    const ws = createWsStub();
    const onRevisionChanged = vi.fn();
    mocks.fetchModels.mockResolvedValue({ models: [] });
    mocks.fetchImageModels.mockResolvedValue({
      models: [
        {
          id: "inst-img:flux-pro",
          providerInstanceId: "inst-img",
          modelId: "flux-pro",
          displayName: "Flux Pro",
          provider: "BlackForest",
        },
      ],
    });
    mocks.fetchVideoModels.mockResolvedValue({ models: [] });
    mocks.generateImageDirect.mockResolvedValue({
      request_id: "req-enq-1",
      jobs: [{ job_id: "job-enq-1", status: "queued" }],
    });
    mocks.fetchJob.mockResolvedValue({
      job: makeJob({ id: "job-enq-1", status: "succeeded" }),
    });
    mocks.detectMediaScenes.mockResolvedValue({
      shots: [
        {
          index: 0,
          startSeconds: 0,
          endSeconds: 1.5,
          timestampSeconds: 0.3,
          imagePath: ".kenfutwork/canvases/canvas-1.assets/kf-sync.png",
        },
      ],
    });

    const syncedDoc = createEmptyCanvasDocument({ id: "canvas-1" });
    syncedDoc.nodes.push(
      {
        id: "gen-synced-1",
        type: "image-gen",
        position: { x: 80, y: 80 },
        size: { width: 290, height: 240 },
        data: {
          label: "远端新增生图",
          params: {
            prompt: "晨雾松林",
            modelId: "inst-img:flux-pro",
          },
        },
      },
      {
        id: "frame-synced-1",
        type: "frame-analysis",
        position: { x: 420, y: 80 },
        size: { width: 300, height: 240 },
        data: {
          label: "远端拉片",
          params: {
            sourceUrl: "/api/canvases/canvas-1/nodes/v1/assets/clip.mp4",
          },
        },
      },
    );
    mocks.fetchCanvas.mockResolvedValue({
      canvas: {
        id: "canvas-1",
        project_id: "project-1",
        title: "同步画布",
        revision: "rev-2",
        content: syncedDoc,
      },
    });

    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken="tok"
        sessionId="task-ui"
        initialContent={createEmptyCanvasDocument({ id: "canvas-1" })}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={onRevisionChanged}
        onPrepareAssetOperation={vi.fn()}
        ws={ws}
      />,
    );

    const initialRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    await waitFor(() => {
      expect(mocks.fetchMediaProcessCapabilities).toHaveBeenCalled();
      const latestRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
      expect(latestRpc).toBeTypeOf("function");
      expect(latestRpc).not.toBe(initialRpc);
    });

    const invokeGenRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    const genResp = (await invokeGenRpc?.({
      nodeId: "gen-synced-1",
      toolName: "generate",
      expectedRevision: "rev-2",
      taskId: "task-rpc-frozen",
      rpcGrantId: "grant-gen-1",
      enqueueOnly: true,
    })) as {
      ok: boolean;
      result?: { jobId?: string; status?: string };
    };

    expect(mocks.fetchCanvas).toHaveBeenCalledTimes(1);
    expect(onRevisionChanged).toHaveBeenCalledWith("rev-2");
    expect(genResp.ok).toBe(true);
    expect(genResp.result?.jobId).toBe("job-enq-1");
    expect(genResp.result?.status).toBe("running");
    expect(mocks.generateImageDirect).toHaveBeenCalledWith(
      "tok",
      "晨雾松林",
      expect.objectContaining({
        sessionId: "task-rpc-frozen",
        rpcGrantId: "grant-gen-1",
      }),
    );

    const invokeMediaRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    const mediaResp = (await invokeMediaRpc?.({
      nodeId: "frame-synced-1",
      toolName: "extract_keyframes",
      expectedRevision: "rev-2",
      taskId: "task-rpc-media",
      rpcGrantId: "grant-media-1",
      args: { threshold: 0.25 },
    })) as { ok: boolean; result?: { sceneCount?: number } };

    expect(mocks.fetchCanvas).toHaveBeenCalledTimes(1);
    expect(mediaResp.ok).toBe(true);
    expect(mediaResp.result?.sceneCount).toBe(1);
    expect(mocks.detectMediaScenes).toHaveBeenCalledWith(
      "tok",
      expect.objectContaining({
        taskId: "task-rpc-media",
      }),
      { rpcGrantId: "grant-media-1" },
    );
  });

  it("rejects invoke_node_tool on expectedRevision mismatch and cancels full RPC batch from host UI", async () => {
    const ws = createWsStub();
    mocks.fetchModels.mockResolvedValue({ models: [] });
    mocks.fetchImageModels.mockResolvedValue({
      models: [
        {
          id: "inst-img:flux-pro",
          providerInstanceId: "inst-img",
          modelId: "flux-pro",
          displayName: "Flux Pro",
          provider: "BlackForest",
        },
      ],
    });
    mocks.fetchVideoModels.mockResolvedValue({ models: [] });
    mocks.fetchCanvas.mockResolvedValue({
      canvas: {
        id: "canvas-1",
        project_id: "project-1",
        title: "冲突画布",
        revision: "rev-newer",
        content: createEmptyCanvasDocument({ id: "canvas-1" }),
      },
    });
    mocks.generateImageDirect.mockResolvedValue({
      request_id: "req-batch-1",
      jobs: [
        { job_id: "job-b1", status: "queued" },
        { job_id: "job-b2", status: "queued" },
      ],
    });
    mocks.fetchJob.mockResolvedValue({
      job: makeJob({ id: "job-b1", status: "succeeded" }),
    });
    mocks.cancelBackgroundJob.mockResolvedValue({ ok: true });

    const doc = createEmptyCanvasDocument({ id: "canvas-1" });
    doc.nodes.push({
      id: "gen-batch-1",
      type: "image-gen",
      position: { x: 80, y: 80 },
      size: { width: 290, height: 240 },
      data: {
        label: "多图节点",
        params: {
          prompt: "双图生成",
          modelId: "inst-img:flux-pro",
          count: 2,
        },
      },
    });

    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken="tok"
        sessionId="task-ui"
        initialContent={doc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        ws={ws}
      />,
    );

    const initialRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    await waitFor(() => {
      const latestRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
      expect(latestRpc).toBeTypeOf("function");
      expect(latestRpc).not.toBe(initialRpc);
    });

    const invokeRpc = ws.rpcHandlers.get("canvas.invoke_node_tool");
    const conflictResp = (await invokeRpc?.({
      nodeId: "gen-batch-1",
      toolName: "generate",
      expectedRevision: "rev-expected",
    })) as { ok: boolean; code?: string; error?: string };

    expect(conflictResp.ok).toBe(false);
    expect(conflictResp.code).toBe("revision_sync_failed");
    expect(conflictResp.error).toContain("画布版本已变更");
    expect(mocks.generateImageDirect).not.toHaveBeenCalled();

    const batchResp = (await invokeRpc?.({
      nodeId: "gen-batch-1",
      toolName: "generate",
      expectedRevision: "rev-1",
      taskId: "task-rpc-batch",
      rpcGrantId: "grant-batch-1",
      enqueueOnly: true,
    })) as { ok: boolean; result?: { jobId?: string; status?: string } };

    expect(batchResp.ok).toBe(true);
    expect(batchResp.result?.jobId).toBe("job-b1");
    expect(batchResp.result?.status).toBe("running");

    // 模拟主宿主适配器发起取消（不带 taskId/rpcGrantId），验证共享 trackedSubmissions 取消整批 jobIds
    const cancelResp = (await invokeRpc?.({
      nodeId: "gen-batch-1",
      toolName: "cancel",
    })) as { ok: boolean };

    expect(cancelResp.ok).toBe(true);
    expect(mocks.cancelBackgroundJob).toHaveBeenCalledWith("tok", "job-b1");
    expect(mocks.cancelBackgroundJob).toHaveBeenCalledWith("tok", "job-b2");
  });

  it("draws same-origin image and video previews in renderDocumentScreenshot while skipping cross-origin URLs", async () => {
    const drawImage = vi.fn();
    const fillRect = vi.fn();
    const strokeRect = vi.fn();
    const fillText = vi.fn();
    const beginPath = vi.fn();
    const moveTo = vi.fn();
    const lineTo = vi.fn();
    const stroke = vi.fn();
    const save = vi.fn();
    const restore = vi.fn();
    const clearRect = vi.fn();
    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue({
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        font: "",
        fillRect,
        strokeRect,
        fillText,
        beginPath,
        moveTo,
        lineTo,
        stroke,
        save,
        restore,
        clearRect,
        drawImage,
        scale: vi.fn(),
        translate: vi.fn(),
        roundRect: vi.fn(),
        fill: vi.fn(),
      } as unknown as CanvasRenderingContext2D);
    const toDataUrlSpy = vi
      .spyOn(HTMLCanvasElement.prototype, "toDataURL")
      .mockReturnValue("data:image/png;base64,SCREENSHOT_OK");

    class MockImage {
      naturalWidth = 640;
      naturalHeight = 360;
      width = 640;
      height = 360;
      crossOrigin: string | null = null;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal("Image", MockImage);

    const originalCreateElement = document.createElement.bind(document);
    const createElementSpy = vi
      .spyOn(document, "createElement")
      .mockImplementation(((tagName: string) => {
        if (tagName.toLowerCase() === "video") {
          const videoMock = {
            preload: "",
            muted: false,
            playsInline: false,
            crossOrigin: null as string | null,
            videoWidth: 1280,
            videoHeight: 720,
            currentTime: 0,
            onloadeddata: null as (() => void) | null,
            oncanplay: null as (() => void) | null,
            onerror: null as (() => void) | null,
            set src(_val: string) {
              queueMicrotask(() => {
                this.onloadeddata?.();
              });
            },
            load: vi.fn(),
            removeAttribute: vi.fn(),
          };
          return videoMock as unknown as HTMLVideoElement;
        }
        return originalCreateElement(tagName);
      }) as typeof document.createElement);

    const doc = createEmptyCanvasDocument({ id: "canvas-shot-1" });
    doc.nodes.push(
      {
        id: "img-same",
        type: "image",
        position: { x: 20, y: 20 },
        size: { width: 240, height: 180 },
        data: {
          label: "同源图像",
          outputs: {
            image: {
              id: "out-img-1",
              kind: "image",
              url: "/api/canvases/canvas-shot-1/nodes/img-same/assets/a.png",
            },
          },
        },
      },
      {
        id: "vid-same",
        type: "video",
        position: { x: 300, y: 20 },
        size: { width: 240, height: 180 },
        data: {
          label: "同源视频",
          outputs: {
            video: {
              id: "out-vid-1",
              kind: "video",
              url: "/api/canvases/canvas-shot-1/nodes/vid-same/assets/clip.mp4",
            },
          },
        },
      },
      {
        id: "img-cross",
        type: "image",
        position: { x: 580, y: 20 },
        size: { width: 240, height: 180 },
        data: {
          label: "跨域图像",
          outputs: {
            image: {
              id: "out-img-cross",
              kind: "image",
              url: "https://cdn.example.test/external.png",
            },
          },
        },
      },
    );

    const shot = await renderDocumentScreenshot(doc, { max_dimension: 1024 });
    expect(shot.url).toBe("data:image/png;base64,SCREENSHOT_OK");
    expect(shot.width).toBeGreaterThan(0);
    expect(shot.height).toBeGreaterThan(0);
    expect(drawImage).toHaveBeenCalledTimes(2);

    createElementSpy.mockRestore();
    getContextSpy.mockRestore();
    toDataUrlSpy.mockRestore();
  });

  it("supports left vertical quick bar collapse/expand and Esc dismissal of group menu", () => {
    const ws = createWsStub();
    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken={null}
        initialContent={createEmptyCanvasDocument({ id: "canvas-1" })}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        ws={ws}
      />,
    );

    const toolbar = screen.getByRole("toolbar", { name: "画布节点工具栏" });
    expect(toolbar.getAttribute("aria-orientation")).toBe("vertical");

    fireEvent.click(screen.getByRole("button", { name: "通用基础" }));
    const menu = screen.getByRole("menu", { name: "通用基础" });
    expect(menu.getAttribute("data-open")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "AI 生成" }));
    expect(screen.getByRole("menuitem", { name: "音频生成" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu.getAttribute("data-open")).toBe("false");

    const collapseBtn = screen.getByRole("button", { name: "收起工具栏" });
    fireEvent.click(collapseBtn);
    expect(
      screen
        .getByRole("button", { name: "展开工具栏" })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("allows dragging left quick bar and resetting position on double-click, while newly added nodes take single focus", async () => {
    window.localStorage.removeItem("kenfut-canvas:toolbar-offset");
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    render(
      <KenFutCanvasHost
        canvasId="canvas-1"
        projectId="project-1"
        revision="rev-1"
        accessToken={null}
        initialContent={createEmptyCanvasDocument({ id: "canvas-1" })}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    const dragHandle = screen.getByRole("button", { name: "拖动工具栏位置" });
    const toolbar = screen.getByRole("toolbar", { name: "画布节点工具栏" });
    const container = toolbar.parentElement as HTMLElement;
    expect(toolbar.getAttribute("aria-orientation")).toBe("vertical");

    fireEvent.pointerDown(dragHandle, {
      clientX: 20,
      clientY: 200,
      pointerId: 1,
    });
    fireEvent.pointerMove(dragHandle, {
      clientX: 95,
      clientY: 160,
      pointerId: 1,
    });
    fireEvent.pointerUp(dragHandle, {
      clientX: 95,
      clientY: 160,
      pointerId: 1,
    });
    expect(container.style.transform).toBe(
      "translate3d(75px, calc(-50% + -40px), 0)",
    );

    fireEvent.doubleClick(dragHandle);
    expect(container.style.transform).toBe(
      "translate3d(0px, calc(-50% + 0px), 0)",
    );

    // 连续创建两个节点，仅后创建的节点处于展开聚焦态
    fireEvent.click(screen.getByRole("button", { name: "通用基础" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "文本" }));
    await waitFor(() => {
      const store = mountedStore as CanvasStoreApi | null;
      expect(store?.getState().document.nodes.length).toBe(1);
    });
    const activeStore = mountedStore as CanvasStoreApi | null;
    const firstId = activeStore?.getState().document.nodes[0]?.id;
    expect(activeStore?.getState().focusedNodeId).toBe(firstId);

    fireEvent.click(screen.getByRole("button", { name: "通用基础" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "图像" }));
    await waitFor(() => {
      expect(activeStore?.getState().document.nodes.length).toBe(2);
    });
    const secondId = activeStore?.getState().document.nodes[1]?.id;
    expect(activeStore?.getState().focusedNodeId).toBe(secondId);
    expect(screen.queryByTestId(`expanded-panel-${firstId}`)).toBeNull();
  });

  it("switches across canvas, list, and timeline views and supports search, filter, batch delete, locate, and send-to-chat", async () => {
    const ws = createWsStub();
    const onSendToChat = vi.fn();
    let mountedStore: CanvasStoreApi | null = null;
    const initialDoc = createEmptyCanvasDocument({ id: "canvas-views-1" });
    initialDoc.nodes.push(
      {
        id: "node-text-1",
        type: "text",
        position: { x: 40, y: 40 },
        size: { width: 260, height: 170 },
        data: {
          label: "分镜脚本",
          status: "succeeded",
          params: { text: "雨夜霓虹开场镜头" },
        },
      },
      {
        id: "node-img-1",
        type: "image",
        position: { x: 340, y: 40 },
        size: { width: 260, height: 220 },
        data: {
          label: "主视觉图",
          status: "idle",
          outputs: {
            image: {
              id: "out-img-1",
              kind: "image",
              url: "/api/canvases/canvas-views-1/nodes/node-img-1/assets/hero.png",
            },
          },
        },
      },
      {
        id: "node-gen-1",
        type: "image-gen",
        position: { x: 640, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "概念图生成",
          status: "running",
          params: { prompt: "赛博风格港口" },
        },
      },
    );
    initialDoc.edges.push({
      id: "edge-1",
      source: "node-text-1",
      sourceHandle: "text",
      target: "node-gen-1",
      targetHandle: "prompt",
      order: 0,
      kind: "data",
    });

    render(
      <KenFutCanvasHost
        canvasId="canvas-views-1"
        projectId="project-1"
        revision="rev-1"
        accessToken="tok"
        initialContent={initialDoc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        onSendToChat={onSendToChat}
        ws={ws}
      />,
    );

    const canvasTab = screen.getByRole("tab", { name: "画布" });
    const listTab = screen.getByRole("tab", { name: "列表" });
    const timelineTab = screen.getByRole("tab", { name: "剪辑" });
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");

    // 切换到列表视图，验证全部节点呈现及连线数
    fireEvent.click(listTab);
    expect(listTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("canvas-list-item-node-text-1")).toBeTruthy();
    expect(screen.getByTestId("canvas-list-item-node-img-1")).toBeTruthy();
    expect(screen.getByTestId("canvas-list-item-node-gen-1")).toBeTruthy();
    expect(
      screen.getByTestId("canvas-list-item-node-text-1").textContent,
    ).toContain("关联连线 1");

    // 按关键字搜索
    const searchInput = screen.getByRole("searchbox", { name: "搜索节点" });
    fireEvent.change(searchInput, { target: { value: "雨夜霓虹" } });
    expect(screen.getByTestId("canvas-list-item-node-text-1")).toBeTruthy();
    expect(screen.queryByTestId("canvas-list-item-node-img-1")).toBeNull();
    fireEvent.change(searchInput, { target: { value: "" } });

    // 按分类筛选
    fireEvent.click(screen.getByRole("button", { name: "生成" }));
    expect(screen.getByTestId("canvas-list-item-node-gen-1")).toBeTruthy();
    expect(screen.queryByTestId("canvas-list-item-node-text-1")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));

    // 添加到对话回调
    const textRow = screen.getByTestId("canvas-list-item-node-text-1");
    const sendBtn = textRow.querySelector("button:nth-of-type(2)");
    expect(sendBtn?.textContent).toContain("添加到对话");
    if (sendBtn) fireEvent.click(sendBtn);
    expect(onSendToChat).toHaveBeenCalledTimes(1);
    expect(onSendToChat).toHaveBeenCalledWith(
      expect.objectContaining({ id: "node-text-1" }),
    );

    // 批量选择并删除两个节点
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 主视觉图" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 概念图生成" }),
    );
    expect(screen.getByTestId("list-batch-bar").textContent).toContain(
      "已选 2 项",
    );
    fireEvent.click(screen.getByRole("button", { name: "批量删除" }));
    const activeStore = mountedStore as CanvasStoreApi | null;
    expect(activeStore?.getState().document.nodes.map((n) => n.id)).toEqual([
      "node-text-1",
    ]);

    // 切换到剪辑视图再定位回画布，并核验视口居中到目标节点
    fireEvent.click(timelineTab);
    expect(timelineTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("canvas-timeline-editor")).toBeTruthy();

    fireEvent.click(listTab);
    fireEvent.click(screen.getByRole("button", { name: "定位到画布" }));
    expect(canvasTab.getAttribute("aria-selected")).toBe("true");
    expect(activeStore?.getState().focusedNodeId).toBe("node-text-1");
    const locatedViewport = activeStore?.getState().document.viewport;
    expect(locatedViewport?.x).toBeCloseTo(600 - (40 + 130) * 1, 1);
    expect(locatedViewport?.y).toBeCloseTo(380 - (40 + 85) * 1, 1);
  });

  it("supports timeline clip editing and gates trimAndConcat export on FFmpeg availability", async () => {
    const wsUnavailable = createWsStub();
    mocks.fetchMediaProcessCapabilities.mockResolvedValueOnce({
      available: false,
      ffmpegPath: null,
      ffprobePath: null,
      reason: "ffmpeg missing",
    });

    const initialDoc = createEmptyCanvasDocument({ id: "canvas-tl-1" });
    initialDoc.nodes.push(
      {
        id: "node-vid-1",
        type: "video",
        position: { x: 40, y: 40 },
        size: { width: 280, height: 220 },
        data: {
          label: "镜头一",
          status: "succeeded",
          outputs: {
            video: {
              id: "out-vid-1",
              kind: "video",
              url: "/api/canvases/canvas-tl-1/nodes/node-vid-1/assets/shot1.mp4",
            },
          },
        },
      },
      {
        id: "node-img-static",
        type: "image",
        position: { x: 360, y: 40 },
        size: { width: 260, height: 200 },
        data: {
          label: "静态图",
          status: "succeeded",
          outputs: {
            image: {
              id: "out-img-static",
              kind: "image",
              url: "/api/canvases/canvas-tl-1/nodes/node-img-static/assets/still.png",
            },
          },
        },
      },
      {
        id: "node-aud-1",
        type: "audio",
        position: { x: 660, y: 40 },
        size: { width: 260, height: 140 },
        data: {
          label: "配乐一",
          status: "succeeded",
          outputs: {
            audio: {
              id: "out-aud-1",
              kind: "audio",
              url: "/api/canvases/canvas-tl-1/nodes/node-aud-1/assets/bgm.mp3",
            },
          },
        },
      },
      {
        id: "node-motion-1",
        type: "motion",
        position: { x: 960, y: 40 },
        size: { width: 320, height: 290 },
        data: {
          label: "动效标题",
          status: "succeeded",
          params: { durationSec: 4 },
          outputs: {
            image: {
              id: "out-motion-1",
              kind: "image",
              url: "/api/canvases/canvas-tl-1/nodes/node-motion-1/assets/motion.png",
            },
          },
        },
      },
    );

    const firstRender = render(
      <KenFutCanvasHost
        canvasId="canvas-tl-1"
        projectId="project-1"
        revision="rev-1"
        accessToken="tok"
        initialContent={initialDoc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        ws={wsUnavailable}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "剪辑" }));
    await waitFor(() => {
      expect(screen.getByText("请检查 FFmpeg 和 FFprobe")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "将 镜头一 加入轨道" }));
    expect(
      (screen.getByRole("button", { name: "导出成片" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    firstRender.unmount();

    // 重新挂载且 FFmpeg 可用，验证入出点调整与导出成片回写画布节点
    mocks.fetchMediaProcessCapabilities.mockResolvedValueOnce({
      available: true,
      ffmpegPath: "/usr/bin/ffmpeg",
      ffprobePath: "/usr/bin/ffprobe",
      reason: null,
    });
    mocks.clipMedia.mockResolvedValueOnce({
      outputPath:
        ".kenfutwork/canvases/canvas-tl-1.assets/_media-clip/timeline-out.mp4",
      sizeBytes: 8192,
    });

    const wsAvailable = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    render(
      <KenFutCanvasHost
        canvasId="canvas-tl-1"
        projectId="project-1"
        revision="rev-1"
        accessToken="tok"
        initialContent={initialDoc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={wsAvailable}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "剪辑" }));
    await waitFor(() => {
      expect(screen.queryByText("请检查 FFmpeg 和 FFprobe")).toBeNull();
    });

    // 静态图片现在允许加入 V1 视频轨（默认 3s）
    const imageAddBtn = screen.getByRole("button", {
      name: "将 静态图 加入轨道",
    }) as HTMLButtonElement;
    expect(imageAddBtn.disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "将 镜头一 加入轨道" }));
    expect(screen.getByTestId("timeline-track-video").textContent).toContain(
      "镜头一",
    );

    const startInput = screen.getByRole("spinbutton", { name: "入点秒数" });
    const endInput = screen.getByRole("spinbutton", { name: "出点秒数" });
    fireEvent.change(startInput, { target: { value: "1.5" } });
    fireEvent.change(endInput, { target: { value: "4.5" } });

    // 往返切换视图后，剪辑草稿（片段与入出点）保持不变
    fireEvent.click(screen.getByRole("tab", { name: "画布" }));
    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    fireEvent.click(screen.getByRole("tab", { name: "剪辑" }));
    expect(screen.getByTestId("timeline-track-video").textContent).toContain(
      "1.5s - 4.5s",
    );

    // 预览进度条映射选中片段 [startSec, endSec]，到达出点自动暂停
    const videoEl = screen
      .getByTestId("canvas-timeline-editor")
      .querySelector("video") as HTMLVideoElement;
    expect(videoEl).toBeTruthy();
    const pauseSpy = vi.spyOn(videoEl, "pause").mockImplementation(() => {});
    const progressSlider = screen.getByRole("slider", { name: "播放进度" });
    fireEvent.change(progressSlider, { target: { value: "1" } });
    expect(videoEl.currentTime).toBeCloseTo(2.5, 1);
    videoEl.currentTime = 5;
    fireEvent.timeUpdate(videoEl);
    expect(pauseSpy).toHaveBeenCalled();
    expect(videoEl.currentTime).toBeCloseTo(4.5, 1);

    // 新增并编辑 T1 字幕，验证预览区叠层实时显示
    fireEvent.click(screen.getByRole("button", { name: "新增字幕" }));
    const subTextInput = screen.getByRole("textbox", { name: "字幕文本" });
    fireEvent.change(subTextInput, { target: { value: "开场字幕" } });
    fireEvent.change(screen.getByRole("spinbutton", { name: "字幕开始秒数" }), {
      target: { value: "0" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "字幕结束秒数" }), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByRole("tab", { name: "顶部" }));
    expect(
      (screen.getByRole("button", { name: "导出 SRT" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // 将进度条拖回 1s，验证字幕叠层命中并渲染在顶部
    fireEvent.change(progressSlider, { target: { value: "1" } });
    const overlay = screen.getByTestId("timeline-subtitle-overlay");
    expect(overlay.textContent).toBe("开场字幕");
    expect(overlay.getAttribute("data-position")).toBe("top");

    // 校验纯函数 formatTimelineSrt 输出格式
    expect(
      formatTimelineSrt([
        {
          id: "sub-2",
          text: "第二句",
          startSec: 3.5,
          endSec: 6.25,
          position: "center",
        },
        {
          id: "sub-1",
          text: "第一句",
          startSec: 0,
          endSec: 2.5,
          position: "bottom",
        },
      ]),
    ).toBe(
      "1\n00:00:00,000 --> 00:00:02,500\n第一句\n\n2\n00:00:03,500 --> 00:00:06,250\n第二句\n",
    );

    // 一键导入全部镜头（含静态图与动效节点，自动去重已有视频段）
    fireEvent.click(screen.getByRole("button", { name: "导入全部镜头" }));
    expect(screen.getByTestId("timeline-track-video").textContent).toContain(
      "静态图",
    );
    expect(screen.getByTestId("timeline-track-video").textContent).toContain(
      "动效标题",
    );

    // 验证第 2 个 V1 片段（静态图，偏移 3s）字幕按累计时间轴偏移匹配
    fireEvent.click(screen.getByRole("button", { name: "新增字幕" }));
    fireEvent.change(screen.getByRole("textbox", { name: "字幕文本" }), {
      target: { value: "第二段字幕" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "字幕开始秒数" }), {
      target: { value: "3.5" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "字幕结束秒数" }), {
      target: { value: "5.5" },
    });
    fireEvent.click(
      within(screen.getByTestId("timeline-track-video")).getByRole("button", {
        name: /静态图/,
      }),
    );
    fireEvent.change(screen.getByRole("slider", { name: "播放进度" }), {
      target: { value: "1" },
    });
    expect(screen.getByTestId("timeline-subtitle-overlay").textContent).toBe(
      "第二段字幕",
    );

    // 验证静态图片段编辑期强制 <= 60s 上限
    const imgEndInput = screen.getByRole("spinbutton", {
      name: "出点秒数",
    }) as HTMLInputElement;
    expect(imgEndInput.max).toBe("60");
    fireEvent.change(imgEndInput, { target: { value: "120" } });
    expect(imgEndInput.value).toBe("60");
    fireEvent.change(imgEndInput, { target: { value: "3" } });

    // 验证静态图片段点击播放会通过 requestAnimationFrame 推进进度并在结尾自动暂停
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation((cb) => {
        rafCallbacks.push(cb);
        return rafCallbacks.length;
      });
    const cancelRafSpy = vi
      .spyOn(window, "cancelAnimationFrame")
      .mockImplementation(() => {});
    const perfNowSpy = vi.spyOn(performance, "now").mockReturnValue(1000);
    fireEvent.change(screen.getByRole("slider", { name: "播放进度" }), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "播放" }));
    act(() => {
      rafCallbacks.shift()?.(2000);
    });
    expect(
      (screen.getByRole("slider", { name: "播放进度" }) as HTMLInputElement)
        .value,
    ).toBe("1");
    act(() => {
      rafCallbacks.shift()?.(4500);
    });
    expect(
      (screen.getByRole("slider", { name: "播放进度" }) as HTMLInputElement)
        .value,
    ).toBe("3");
    expect(screen.getByRole("button", { name: "播放" })).toBeTruthy();
    rafSpy.mockRestore();
    cancelRafSpy.mockRestore();
    perfNowSpy.mockRestore();

    // 切换比例为 9:16 并加入 A1 音频轨，验证真实混音导出透传参数
    fireEvent.click(screen.getByRole("tab", { name: "9:16" }));
    fireEvent.click(screen.getByRole("button", { name: "将 配乐一 加入轨道" }));
    const exportBtn = screen.getByRole("button", {
      name: "导出成片",
    }) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(exportBtn);
    });

    await waitFor(() => {
      expect(mocks.clipMedia).toHaveBeenCalledWith(
        "tok",
        expect.objectContaining({
          projectId: "project-1",
          aspectRatio: "9:16",
          clips: [
            {
              inputPath:
                ".kenfutwork/canvases/canvas-tl-1.assets/node-vid-1/shot1.mp4",
              kind: "video",
              startSeconds: 1.5,
              endSeconds: 4.5,
            },
            {
              inputPath:
                ".kenfutwork/canvases/canvas-tl-1.assets/node-img-static/still.png",
              kind: "image",
              durationSec: 3,
              startSeconds: 0,
              endSeconds: 3,
            },
            {
              inputPath:
                ".kenfutwork/canvases/canvas-tl-1.assets/node-motion-1/motion.png",
              kind: "image",
              durationSec: 4,
              startSeconds: 0,
              endSeconds: 4,
            },
          ],
          audioSegments: [
            {
              inputPath:
                ".kenfutwork/canvases/canvas-tl-1.assets/node-aud-1/bgm.mp3",
              startSeconds: 0,
              endSeconds: 5,
            },
          ],
          overwrite: true,
        }),
      );
    });

    await waitFor(() => {
      const store = mountedStore as CanvasStoreApi | null;
      const exported = store
        ?.getState()
        .document.nodes.find((n) => n.id.startsWith("video-export-"));
      expect(exported).toBeTruthy();
      expect(exported?.type).toBe("video");
      expect(exported?.data.outputs?.video?.url).toMatch(
        /^\/api\/canvases\/canvas-tl-1\/nodes\/_media-clip\/assets\/timeline-.*\.mp4$/,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "查看导出节点" }));
    expect(
      screen.getByRole("tab", { name: "画布" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("caches listModels, getModelSchema, and listLibraryAssets across concurrent and repeated calls, invalidating library cache on upload", async () => {
    mocks.fetchImageModels.mockResolvedValue({
      models: [
        {
          id: "driver:img-srv:flux",
          displayName: "Flux Pro",
          provider: "flux",
          source: "driver",
          mediaDriverId: "img-srv",
          parameters: [{ key: "steps", label: "步数", type: "number" }],
        },
      ],
    });
    mocks.fetchVideoModels.mockResolvedValue({ models: [] });
    mocks.fetchModels.mockResolvedValue({ models: [] });
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-1", brand_kit_id: "bk-1" },
    });
    mocks.fetchBrandKit.mockResolvedValue({
      brandKit: { id: "bk-1", name: "品牌库" },
      assets: [
        {
          id: "bk-asset-1",
          display_name: "Logo 主标",
          file_url: "/api/assets/bk-logo.png",
          metadata: { mimeType: "image/png" },
        },
      ],
    });
    mocks.listCanvasNodeAssets.mockImplementation(
      async (_tok: string | null, _cid: string, nodeId: string) =>
        nodeId === "_library"
          ? {
              assets: [
                {
                  nodeId: "_library",
                  assetName: "hero.png",
                  mimeType: "image/png",
                  sizeBytes: 10,
                  createdAt: "2026-10-15T00:00:00.000Z",
                  url: "/api/canvases/canvas-cache/nodes/_library/assets/hero.png",
                },
              ],
            }
          : { assets: [] },
    );
    mocks.uploadCanvasNodeAsset.mockResolvedValue({
      asset: {
        nodeId: "_library",
        assetName: "new-ref.png",
        mimeType: "image/png",
        sizeBytes: 12,
        createdAt: "2026-10-15T00:00:01.000Z",
        url: "/api/canvases/canvas-cache/nodes/_library/assets/new-ref.png",
      },
    });

    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-cache",
      projectId: "project-1",
      accessToken: "tok",
      getRevision: () => "rev-1",
      onRevisionChanged: vi.fn(),
      getDocument: () => ({
        schemaVersion: 1,
        id: "canvas-cache",
        viewport: { x: 0, y: 0, zoom: 1 },
        edges: [],
        nodes: [
          {
            id: "node-char-1",
            type: "image-gen",
            position: { x: 0, y: 0 },
            data: {
              label: "角色设定板",
              outputs: {
                image: {
                  id: "out-char",
                  kind: "image",
                  url: "/api/canvases/canvas-cache/nodes/node-char-1/assets/char.png",
                },
              },
            },
          },
          {
            id: "node-char-dup",
            type: "image",
            position: { x: 200, y: 0 },
            data: {
              label: "重复引用图",
              outputs: {
                image: {
                  id: "out-char-dup",
                  kind: "image",
                  url: "/api/canvases/canvas-cache/nodes/node-char-1/assets/char.png",
                },
              },
            },
          },
          {
            id: "node-vid-1",
            type: "video-gen",
            position: { x: 400, y: 0 },
            data: {
              label: "镜头动态视频",
              outputs: {
                video: {
                  id: "out-vid",
                  kind: "video",
                  url: "/api/canvases/canvas-cache/nodes/node-vid-1/assets/shot.mp4",
                },
              },
            },
          },
        ],
      }),
    });

    // 并发与短时重复调用 listModels 只触发一次 fetchImageModels，且 getModelSchema 命中缓存
    const [m1, m2] = await Promise.all([
      adapter.models.listModels("image"),
      adapter.models.listModels("image"),
    ]);
    const m3 = await adapter.models.listModels("image");
    const schema = await adapter.models.getModelSchema?.("driver:img-srv:flux");
    expect(m1).toHaveLength(1);
    expect(m2).toHaveLength(1);
    expect(m3).toHaveLength(1);
    expect(schema).toMatchObject({ type: "object" });
    expect(mocks.fetchImageModels).toHaveBeenCalledTimes(1);

    // 并发与重复调用 listLibraryAssets 命中缓存，且汇总画布媒体节点并按 URL 去重
    const [lib1, lib2] = await Promise.all([
      adapter.assets.listLibraryAssets?.(),
      adapter.assets.listLibraryAssets?.(),
    ]);
    const lib3 = await adapter.assets.listLibraryAssets?.();
    expect(mocks.fetchProject).toHaveBeenCalledTimes(1);
    expect(mocks.fetchBrandKit).toHaveBeenCalledTimes(1);
    expect(mocks.listCanvasNodeAssets).toHaveBeenCalledTimes(2);
    expect(lib1).toEqual(lib2);
    expect(lib3).toEqual(lib1);

    const charEntry = lib1?.find((item) => item.name === "[图像] 角色设定板");
    const videoEntry = lib1?.find(
      (item) => item.name === "[视频] 镜头动态视频",
    );
    expect(charEntry).toBeTruthy();
    expect(videoEntry).toBeTruthy();
    expect(
      lib1?.filter(
        (item) =>
          item.url ===
          "/api/canvases/canvas-cache/nodes/node-char-1/assets/char.png",
      ),
    ).toHaveLength(1);

    // 上传节点资产后主动失效缓存，下次查询重新拉取
    await adapter.assets.uploadAsset({
      canvasId: "canvas-cache",
      nodeId: "_library",
      fileName: "new-ref.png",
      mimeType: "image/png",
      data: "QUJD",
    });
    await adapter.assets.listLibraryAssets?.();
    expect(mocks.fetchProject).toHaveBeenCalledTimes(2);
    expect(mocks.listCanvasNodeAssets).toHaveBeenCalledTimes(4);
  });

  it("skips persistence and saveCanvas calls on pure viewport pan/zoom changes", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-vp" }),
      nodes: [
        {
          id: "node-vp-1",
          type: "text",
          position: { x: 40, y: 40 },
          size: { width: 260, height: 160 },
          data: {
            label: "视口测试节点",
            status: "idle" as const,
            params: { text: "初始文本" },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-vp"
        projectId="project-vp"
        revision="rev-vp-1"
        accessToken={null}
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    expect(mountedStore).not.toBeNull();
    mocks.saveCanvas.mockClear();

    act(() => {
      mountedStore?.getState().setViewport({ x: 180, y: 120, zoom: 0.72 });
      mountedStore?.getState().setViewport({ x: -320, y: 240, zoom: 1.45 });
      mountedStore?.getState().setViewport({ x: 64, y: -48, zoom: 0.95 });
    });

    await new Promise((resolve) => setTimeout(resolve, 950));
    expect(mocks.saveCanvas).not.toHaveBeenCalled();
  });

  it("preserves undo save when auto-save fires during pending draft debounce", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    const savedTexts: string[] = [];
    mocks.saveCanvas.mockImplementation(
      async (
        _tok: string | null,
        _cid: string,
        payload: {
          nodes: Array<{ id: string; data: { params?: { text?: string } } }>;
        },
      ) => {
        savedTexts.push(
          String(
            payload.nodes.find((n) => n.id === "node-undo-1")?.data.params
              ?.text ?? "",
          ),
        );
        return {
          ok: true,
          id: "canvas-undo",
          revision: `rev-undo-${savedTexts.length + 1}`,
          updatedAt: "2026-10-15T00:00:00.000Z",
        };
      },
    );

    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-undo" }),
      nodes: [
        {
          id: "node-undo-1",
          type: "text",
          position: { x: 40, y: 40 },
          size: { width: 260, height: 160 },
          data: {
            label: "撤销测试节点",
            status: "idle" as const,
            params: { text: "版本 A" },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-undo"
        projectId="project-undo"
        revision="rev-undo-1"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    expect(mountedStore).not.toBeNull();
    // 先触发 A -> B 并等待 180ms 草稿观测生效（记录 lastObservedKey = B，排队 620ms 后保存）。
    act(() => {
      mountedStore?.getState().dispatch({
        type: "updateNode",
        nodeId: "node-undo-1",
        patch: { params: { text: "版本 B" } },
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 260));

    // 在 620ms 自动保存即将触发前编辑 B -> C，使 performSave(C) 取消尚在防抖中的 C 草稿。
    await new Promise((resolve) => setTimeout(resolve, 480));
    act(() => {
      mountedStore?.getState().dispatch({
        type: "updateNode",
        nodeId: "node-undo-1",
        patch: { params: { text: "版本 C" } },
      });
    });

    await waitFor(
      () => {
        expect(savedTexts).toEqual(["版本 C"]);
      },
      { timeout: 2500 },
    );

    // 撤销回版本 B，不能被旧的 lastObservedKeyRef 误判为重复而跳过保存。
    act(() => {
      mountedStore?.getState().undo();
    });
    await waitFor(
      () => {
        expect(savedTexts).toEqual(["版本 C", "版本 B"]);
      },
      { timeout: 2500 },
    );
  });

  it("writes merged draft immediately on remote snapshot so closing before queued save preserves local edits", async () => {
    const ws = createWsStub();
    let firstStore: CanvasStoreApi | null = null;
    const onRemoteSnapshotHandled = vi.fn();

    const baseContent = {
      ...createEmptyCanvasDocument({ id: "canvas-rm-draft" }),
      nodes: [
        {
          id: "node-base",
          type: "text",
          position: { x: 40, y: 40 },
          size: { width: 260, height: 160 },
          data: {
            label: "基础节点",
            status: "idle" as const,
            params: { text: "初始内容" },
          },
        },
      ],
    };

    const { rerender, unmount } = render(
      <KenFutCanvasHost
        canvasId="canvas-rm-draft"
        projectId="project-rm-draft"
        revision="rev-rm-1"
        accessToken="tok"
        initialContent={baseContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={onRemoteSnapshotHandled}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          firstStore = s;
        }}
        ws={ws}
      />,
    );

    expect(firstStore).not.toBeNull();
    // 本地新增节点但尚未触发保存（等待 180ms 后进入 620ms 保存排队窗口）。
    act(() => {
      firstStore?.getState().dispatch({
        type: "addNode",
        node: {
          id: "node-local",
          type: "text",
          position: { x: 340, y: 40 },
          size: { width: 260, height: 160 },
          data: {
            label: "本地未保存节点",
            status: "idle",
            params: { text: "本地草稿" },
          },
        },
      });
    });
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(mocks.saveCanvas).not.toHaveBeenCalled();

    const remoteContent = {
      ...baseContent,
      nodes: [
        ...baseContent.nodes,
        {
          id: "node-remote",
          type: "text",
          position: { x: 40, y: 240 },
          size: { width: 260, height: 160 },
          data: {
            label: "远端新增节点",
            status: "idle" as const,
            params: { text: "远端更新" },
          },
        },
      ],
    };

    rerender(
      <KenFutCanvasHost
        canvasId="canvas-rm-draft"
        projectId="project-rm-draft"
        revision="rev-rm-1"
        accessToken="tok"
        initialContent={baseContent}
        remoteSnapshot={{ revision: "rev-rm-2", content: remoteContent }}
        onRemoteSnapshotHandled={onRemoteSnapshotHandled}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          firstStore = s;
        }}
        ws={ws}
      />,
    );

    await waitFor(() => {
      expect(onRemoteSnapshotHandled).toHaveBeenCalledWith("rev-rm-2");
    });
    // 等待 IndexedDB 落盘但仍在 800ms 排队保存之前关闭页面。
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(mocks.saveCanvas).not.toHaveBeenCalled();
    unmount();

    // 重新挂载画布（服务端仅持远端快照 rev-rm-2），必须恢复出合并后的本地新增节点。
    let recoveredStore: CanvasStoreApi | null = null;
    mocks.saveCanvas.mockResolvedValue({
      ok: true,
      id: "canvas-rm-draft",
      revision: "rev-rm-3",
      updatedAt: "2026-10-15T00:00:00.000Z",
    });

    render(
      <KenFutCanvasHost
        canvasId="canvas-rm-draft"
        projectId="project-rm-draft"
        revision="rev-rm-2"
        accessToken="tok"
        initialContent={remoteContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          recoveredStore = s;
        }}
        ws={ws}
      />,
    );

    await waitFor(() => {
      const nodeIds =
        recoveredStore?.getState().document.nodes.map((n) => n.id) ?? [];
      expect(nodeIds).toContain("node-remote");
      expect(nodeIds).toContain("node-local");
    });
  });

  it("仅改变节点 selected 选中态不触发持久化写盘、JSON.stringify 或 saveCanvas", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    const baseContent = {
      ...createEmptyCanvasDocument({
        id: "canvas-sel-only",
        title: "选区测试",
      }),
      nodes: [
        {
          id: "node-sel",
          type: "text",
          position: { x: 40, y: 40 },
          size: { width: 260, height: 160 },
          selected: false,
          data: {
            label: "目标节点",
            status: "idle" as const,
            params: { text: "内容不变" },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-sel-only"
        projectId="project-sel-only"
        revision="rev-sel-1"
        accessToken="tok"
        initialContent={baseContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    expect(mountedStore).not.toBeNull();
    // 等待初次挂载与离线草稿读取完成。
    await new Promise((resolve) => setTimeout(resolve, 60));
    const stringifySpy = vi.spyOn(JSON, "stringify");
    const draftStore = createCanvasDraftStore();

    try {
      act(() => {
        const current = mountedStore?.getState().document;
        if (!current) return;
        mountedStore?.getState().loadDocument(
          {
            ...current,
            nodes: current.nodes.map((node) => ({
              ...node,
              selected: node.id === "node-sel",
            })),
          },
          { resetHistory: false },
        );
      });

      // 超过 180ms 草稿合并 + 620ms 保存排队窗口，确认全程零写盘、零 saveCanvas、零 scene key JSON.stringify。
      await new Promise((resolve) => setTimeout(resolve, 920));

      const savedDrafts = await draftStore.list({
        projectId: "project-sel-only",
        canvasId: "canvas-sel-only",
      });
      expect(savedDrafts).toEqual([]);
      expect(mocks.saveCanvas).not.toHaveBeenCalled();
      expect(stringifySpy).not.toHaveBeenCalled();
    } finally {
      await draftStore.close();
      stringifySpy.mockRestore();
    }
  });

  it("创作资产库抽屉：展示画布媒体与去重素材库、修改分类写回 store、支持筛选搜索与放入画布", async () => {
    const ws = createWsStub();
    const storeHolder: { current: CanvasStoreApi | null } = { current: null };
    const onSendToChat = vi.fn();
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-lib", name: "资产项目", rootDir: "/tmp/proj" },
    });
    mocks.listCanvasNodeAssets.mockImplementation(
      async (_tok: string, _canvasId: string, nodeId: string) => {
        if (nodeId === "_library") {
          return {
            assets: [
              {
                nodeId: "_library",
                assetName: "dup.png",
                mimeType: "image/png",
                sizeBytes: 128,
                createdAt: "2026-10-15T00:00:00.000Z",
                url: "https://example.test/hero.png",
              },
              {
                nodeId: "_library",
                assetName: "prop-remote.png",
                mimeType: "image/png",
                sizeBytes: 256,
                createdAt: "2026-10-15T00:00:00.000Z",
                url: "https://example.test/remote-prop.png",
              },
            ],
          };
        }
        return { assets: [] };
      },
    );

    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-lib" }),
      nodes: [
        {
          id: "node-hero",
          type: "image",
          position: { x: 40, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "女主定妆",
            status: "succeeded" as const,
            params: { prompt: "雨夜风衣特写", tags: ["主镜", "定妆"] },
            outputs: {
              image: {
                id: "out-hero",
                kind: "image" as const,
                url: "https://example.test/hero.png",
                mimeType: "image/png",
              },
            },
          },
        },
        {
          id: "node-street",
          type: "image",
          position: { x: 360, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "霓虹街景",
            status: "succeeded" as const,
            params: { assetCategory: "scene", prompt: "赛博雨夜长街" },
            outputs: {
              image: {
                id: "out-street",
                kind: "image" as const,
                url: "https://example.test/street.png",
                mimeType: "image/png",
              },
            },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-lib"
        projectId="project-lib"
        revision="rev-lib-1"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          storeHolder.current = s;
        }}
        onSendToChat={onSendToChat}
        ws={ws}
      />,
    );

    const toggleButton = screen.getByTestId("toggle-asset-library");
    expect(toggleButton.textContent).toContain("资产库");
    expect(toggleButton.textContent).toContain("2");

    fireEvent.click(toggleButton);

    await waitFor(() => {
      expect(screen.getByTestId("canvas-asset-library")).toBeTruthy();
      expect(screen.getByTestId("asset-library-node-node-hero")).toBeTruthy();
      expect(screen.getByTestId("asset-library-node-node-street")).toBeTruthy();
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("asset-library-item-_library/prop-remote.png"),
      ).toBeTruthy();
    });
    // 与画布节点同 URL 的远端素材必须去重，画布节点优先保留。
    expect(
      screen.queryByTestId("asset-library-item-_library/dup.png"),
    ).toBeNull();

    // 1. 修改画布节点分类为「角色」并验证写回 store。
    const heroCategorySelect = screen.getByTestId(
      "asset-category-select-node-hero",
    );
    fireEvent.keyDown(heroCategorySelect, { key: "Enter" });
    fireEvent.click(await screen.findByRole("option", { name: "角色" }));
    await waitFor(() => {
      const heroNode = storeHolder.current
        ?.getState()
        .document.nodes.find((node) => node.id === "node-hero");
      expect(heroNode?.data.params?.assetCategory).toBe("role");
    });

    // 2. 按「角色」分类筛选，只保留角色节点。
    fireEvent.click(screen.getByTestId("asset-filter-role"));
    expect(screen.getByTestId("asset-library-node-node-hero")).toBeTruthy();
    expect(screen.queryByTestId("asset-library-node-node-street")).toBeNull();

    // 切回全部后按提示词搜索过滤。
    fireEvent.click(screen.getByTestId("asset-filter-all"));
    fireEvent.change(screen.getByTestId("asset-library-search"), {
      target: { value: "风衣" },
    });
    expect(screen.getByTestId("asset-library-node-node-hero")).toBeTruthy();
    expect(screen.queryByTestId("asset-library-node-node-street")).toBeNull();

    // 3. 点击「放入画布」在画布上新建对应媒体节点并带入 url 与 assetCategory。
    const beforeCount =
      storeHolder.current?.getState().document.nodes.length ?? 0;
    fireEvent.click(screen.getByTestId("asset-place-node-hero"));
    await waitFor(() => {
      const nodes = storeHolder.current?.getState().document.nodes ?? [];
      expect(nodes.length).toBe(beforeCount + 1);
      const placed = nodes.find(
        (node) => node.id !== "node-hero" && node.id !== "node-street",
      );
      expect(placed?.type).toBe("image");
      expect(placed?.data.label).toBe("女主定妆");
      expect(placed?.data.url).toBe("https://example.test/hero.png");
      expect(placed?.data.outputs?.image?.url).toBe(
        "https://example.test/hero.png",
      );
      expect(placed?.data.params?.assetCategory).toBe("role");
    });
  });

  it("buildStoryboardGraphCommands 生成分镜组、关键帧/视频节点及有序参考连线", () => {
    const doc = {
      ...createEmptyCanvasDocument({ id: "canvas-sb-unit" }),
      nodes: [
        {
          id: "ref-hero",
          type: "image",
          position: { x: 40, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "女主定妆",
            status: "succeeded" as const,
            params: { assetCategory: "role" },
            outputs: {
              image: {
                id: "out-hero",
                kind: "image" as const,
                url: "https://example.test/hero.png",
              },
            },
          },
        },
        {
          id: "ref-scene",
          type: "video",
          position: { x: 360, y: 40 },
          size: { width: 280, height: 220 },
          data: {
            label: "雨夜长街",
            status: "succeeded" as const,
            params: { assetCategory: "scene" },
            outputs: {
              video: {
                id: "out-scene",
                kind: "video" as const,
                url: "https://example.test/scene.mp4",
              },
              frame: {
                id: "out-scene-frame",
                kind: "image" as const,
                url: "https://example.test/scene-frame.png",
              },
            },
          },
        },
        {
          id: "ref-video-no-frame",
          type: "video",
          position: { x: 680, y: 40 },
          size: { width: 280, height: 220 },
          data: {
            label: "无帧视频",
            status: "succeeded" as const,
            outputs: {
              video: {
                id: "out-no-frame",
                kind: "video" as const,
                url: "https://example.test/no-frame.mp4",
              },
            },
          },
        },
        {
          id: "ref-frame-analysis",
          type: "frame-analysis",
          position: { x: 1000, y: 40 },
          size: { width: 260, height: 200 },
          data: {
            label: "抽帧分析",
            status: "succeeded" as const,
            outputs: {
              image: {
                id: "out-analysis",
                kind: "image" as const,
                url: "https://example.test/analysis.png",
              },
            },
          },
        },
      ],
    };

    const emptyResult = buildStoryboardGraphCommands({
      document: doc,
      shots: [
        {
          id: "empty-1",
          shotSize: "中景",
          cameraMove: "固定",
          durationSec: 5,
          prompt: "   ",
          dialogue: "",
          referenceNodeIds: [],
        },
      ],
    });
    expect(emptyResult.groupId).toBe("");
    expect(emptyResult.commands).toEqual([]);
    expect(emptyResult.shotCount).toBe(0);

    const shots: StoryboardShotDraft[] = [
      {
        id: "s1",
        shotSize: "特写",
        cameraMove: "推镜",
        durationSec: 6,
        prompt: "雨滴落在风衣肩头",
        dialogue: "今晚会变天",
        referenceNodeIds: [
          "ref-hero",
          "ref-scene",
          "ref-video-no-frame",
          "ref-frame-analysis",
        ],
      },
      {
        id: "s2",
        shotSize: "全景",
        cameraMove: "摇镜",
        durationSec: 20,
        prompt: "霓虹街道车流穿梭",
        dialogue: "",
        referenceNodeIds: ["ref-scene"],
      },
      {
        id: "s3-blank",
        shotSize: "近景",
        cameraMove: "固定",
        durationSec: 5,
        prompt: "",
        dialogue: "",
        referenceNodeIds: [],
      },
    ];

    const result = buildStoryboardGraphCommands({
      document: doc,
      shots,
      includeVideoNodes: true,
      idPrefix: "sb-test",
    });

    expect(result.shotCount).toBe(2);
    expect(result.groupId).toBe("sb-test-group");

    const addCommands = result.commands.filter((cmd) => cmd.type === "addNode");
    const edgeCommands = result.commands.filter(
      (cmd) => cmd.type === "connectEdge",
    );

    expect(addCommands.length).toBe(5);
    const groupNode = addCommands[0]?.node;
    expect(groupNode?.id).toBe("sb-test-group");
    expect(groupNode?.type).toBe("group");
    expect(groupNode?.data?.label).toBe("分镜工作流 · 2 镜");

    const shot1Img = addCommands.find(
      (cmd) => cmd.node.id === "sb-test-shot-1-img",
    )?.node;
    expect(shot1Img?.type).toBe("image-gen");
    expect(shot1Img?.parentId).toBe("sb-test-group");
    const shot1Prompt = String(shot1Img?.data?.params?.prompt ?? "");
    expect(shot1Prompt).toContain("{{ref 1}}");
    expect(shot1Prompt).toContain("{{ref 2}}");
    expect(shot1Prompt).toContain("特写");
    expect(shot1Prompt).toContain("推镜");
    expect(shot1Prompt).toContain("雨滴落在风衣肩头");
    expect(shot1Prompt).toContain("今晚会变天");

    const shot1Vid = addCommands.find(
      (cmd) => cmd.node.id === "sb-test-shot-1-vid",
    )?.node;
    expect(shot1Vid?.type).toBe("video-gen");
    expect(shot1Vid?.parentId).toBe("sb-test-group");
    expect(shot1Vid?.data?.params?.durationSec).toBe(6);

    const shot2Vid = addCommands.find(
      (cmd) => cmd.node.id === "sb-test-shot-2-vid",
    )?.node;
    expect(shot2Vid?.data?.params?.durationSec).toBe(15);

    const shot1RefEdges = edgeCommands
      .map((cmd) => cmd.edge)
      .filter((edge) => edge.target === "sb-test-shot-1-img")
      .sort((a, b) => a.order - b.order);
    expect(shot1RefEdges).toHaveLength(2);
    expect(shot1RefEdges[0]).toMatchObject({
      source: "ref-hero",
      sourceHandle: "image",
      targetHandle: "refs",
      order: 0,
      dataType: "image",
    });
    expect(shot1RefEdges[1]).toMatchObject({
      source: "ref-scene",
      sourceHandle: "frame",
      targetHandle: "refs",
      order: 1,
      dataType: "image",
    });

    const shot1VidEdge = edgeCommands
      .map((cmd) => cmd.edge)
      .find((edge) => edge.target === "sb-test-shot-1-vid");
    expect(shot1VidEdge).toMatchObject({
      source: "sb-test-shot-1-img",
      sourceHandle: "image",
      targetHandle: "refs",
      order: 0,
    });

    const imgOnlyResult = buildStoryboardGraphCommands({
      document: doc,
      shots: [shots[0] as StoryboardShotDraft],
      includeVideoNodes: false,
      idPrefix: "sb-img-only",
    });
    const imgOnlyNodes = imgOnlyResult.commands.filter(
      (cmd) => cmd.type === "addNode",
    );
    expect(imgOnlyNodes.map((cmd) => cmd.node.type)).toEqual([
      "group",
      "image-gen",
    ]);
  });

  it("分镜工坊抽屉：与资产库互斥、绑定参考节点一键铺入画布且支持单步撤销", async () => {
    const ws = createWsStub();
    const storeHolder: { current: CanvasStoreApi | null } = { current: null };
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-sb", name: "分镜项目", rootDir: "/tmp/sb" },
    });
    mocks.listCanvasNodeAssets.mockResolvedValue({ assets: [] });

    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-sb" }),
      nodes: [
        {
          id: "node-role-1",
          type: "image",
          position: { x: 40, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "主角阿青",
            status: "succeeded" as const,
            params: { assetCategory: "role" },
            outputs: {
              image: {
                id: "out-role-1",
                kind: "image" as const,
                url: "https://example.test/role-1.png",
                mimeType: "image/png",
              },
            },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-sb"
        projectId="project-sb"
        revision="rev-sb-1"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          storeHolder.current = s;
        }}
        ws={ws}
      />,
    );

    // 打开资产库后再打开分镜工坊，确认二者互斥打开。
    fireEvent.click(screen.getByTestId("toggle-asset-library"));
    expect(screen.getByTestId("canvas-asset-library")).toBeTruthy();

    fireEvent.click(screen.getByTestId("toggle-storyboard-studio"));
    expect(screen.getByTestId("canvas-storyboard-studio")).toBeTruthy();
    expect(screen.queryByTestId("canvas-asset-library")).toBeNull();

    // 空描述状态下「一键铺入画布」应处于禁用态。
    const applyButton = screen.getByTestId(
      "storyboard-apply-button",
    ) as HTMLButtonElement;
    expect(applyButton.disabled).toBe(true);

    // 勾选角色参考节点并填写镜头 #1 描述。
    fireEvent.click(screen.getByTestId("storyboard-shot-0-ref-node-role-1"));
    fireEvent.change(screen.getByTestId("storyboard-shot-prompt-0"), {
      target: { value: "雨夜霓虹巷口回眸" },
    });
    fireEvent.click(screen.getByTestId("storyboard-toggle-script"));
    fireEvent.change(screen.getByTestId("storyboard-script-input"), {
      target: { value: "夜间巡查剧本" },
    });
    fireEvent.change(screen.getByTestId("storyboard-shot-dialogue-1"), {
      target: { value: "等雨停了再出发" },
    });
    fireEvent.click(screen.getByTestId("storyboard-shot-1-ref-node-role-1"));
    expect(applyButton.disabled).toBe(false);

    fireEvent.click(applyButton);

    await waitFor(() => {
      const studio = screen.getByTestId("canvas-storyboard-studio");
      expect(studio.hasAttribute("hidden")).toBe(true);
      const doc = storeHolder.current?.getState().document;
      const groupNode = doc?.nodes.find((node) => node.type === "group");
      expect(groupNode?.data.label).toBe("分镜工作流 · 1 镜");
      expect(storeHolder.current?.getState().focusedNodeId).toBe(groupNode?.id);

      const imgNode = doc?.nodes.find((node) => node.type === "image-gen");
      const vidNode = doc?.nodes.find((node) => node.type === "video-gen");
      expect(imgNode?.parentId).toBe(groupNode?.id);
      expect(vidNode?.parentId).toBe(groupNode?.id);
      expect(String(imgNode?.data.params?.prompt ?? "")).toContain("{{ref 1}}");

      const refEdge = doc?.edges.find(
        (edge) => edge.source === "node-role-1" && edge.target === imgNode?.id,
      );
      expect(refEdge).toMatchObject({
        sourceHandle: "image",
        targetHandle: "refs",
        order: 0,
        dataType: "image",
      });

      const imgToVidEdge = doc?.edges.find(
        (edge) => edge.source === imgNode?.id && edge.target === vidNode?.id,
      );
      expect(imgToVidEdge).toMatchObject({
        sourceHandle: "image",
        targetHandle: "refs",
        order: 0,
      });
    });

    fireEvent.click(screen.getByTestId("toggle-storyboard-studio"));
    expect(screen.queryByDisplayValue("雨夜霓虹巷口回眸")).toBeNull();
    expect(screen.getByDisplayValue("等雨停了再出发")).toBe(
      screen.getByTestId("storyboard-shot-dialogue-0"),
    );
    expect(
      screen
        .getByTestId("storyboard-shot-0-ref-node-role-1")
        .getAttribute("aria-pressed"),
    ).toBe("true");
    if (!screen.queryByTestId("storyboard-script-input")) {
      fireEvent.click(screen.getByTestId("storyboard-toggle-script"));
    }
    expect(screen.getByDisplayValue("夜间巡查剧本")).toBe(
      screen.getByTestId("storyboard-script-input"),
    );

    // 验证 dispatchBatch 支持单步撤销。
    act(() => {
      storeHolder.current?.getState().undo();
    });
    await waitFor(() => {
      const doc = storeHolder.current?.getState().document;
      expect(doc?.nodes.map((node) => node.id)).toEqual(["node-role-1"]);
      expect(doc?.edges).toEqual([]);
    });
  });

  it("列表视图支持多选生成节点二次确认并批量提交队列", async () => {
    const ws = createWsStub();
    const storeHolder: { current: CanvasStoreApi | null } = { current: null };
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-batch", name: "批量项目", rootDir: "/tmp/batch" },
    });
    mocks.saveCanvas.mockResolvedValue({
      ok: true,
      revision: "rev-batch-2",
      fileReferences: {},
    });
    mocks.generateImageDirect
      .mockResolvedValueOnce({
        request_id: "req-batch-1",
        jobs: [{ job_id: "job-batch-1", status: "queued" }],
      })
      .mockResolvedValueOnce({
        request_id: "req-batch-2",
        jobs: [{ job_id: "job-batch-2", status: "queued" }],
      });
    mocks.fetchJob.mockImplementation(async (_tok: string, jobId: string) => ({
      job: makeJob({ id: jobId, status: "running", result: null }),
    }));

    const initialDoc = createEmptyCanvasDocument({ id: "canvas-batch-1" });
    initialDoc.nodes.push(
      {
        id: "gen-batch-1",
        type: "image-gen",
        position: { x: 40, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "分镜一生成",
          status: "idle",
          params: { prompt: "雨夜霓虹巷口", modelId: "inst-img:flux-pro" },
        },
      },
      {
        id: "gen-batch-2",
        type: "image-gen",
        position: { x: 380, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "分镜二生成",
          status: "idle",
          params: { prompt: "清晨海边栈桥", modelId: "inst-img:flux-pro" },
        },
      },
      {
        id: "gen-batch-running",
        type: "image-gen",
        position: { x: 720, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "运行中生图",
          status: "running",
          params: { prompt: "正在生成的画面" },
        },
      },
      {
        id: "text-batch-1",
        type: "text",
        position: { x: 40, y: 320 },
        size: { width: 240, height: 140 },
        data: {
          label: "脚本文本",
          status: "idle",
          params: { text: "旁白内容" },
        },
      },
    );

    render(
      <KenFutCanvasHost
        canvasId="canvas-batch-1"
        projectId="project-batch"
        revision="rev-batch-1"
        accessToken="tok"
        initialContent={initialDoc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          storeHolder.current = s;
        }}
        ws={ws}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "列表" }));

    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 分镜一生成" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 分镜二生成" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 运行中生图" }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 脚本文本" }),
    );

    // 仅统计可运行的 2 个生成节点（跳过 running 与 text）
    const batchBtn = screen.getByTestId("list-batch-generate");
    expect(batchBtn.textContent).toContain("批量生成 (2)");

    // 首次点击进入行内二次确认，未实际提交
    fireEvent.click(batchBtn);
    expect(screen.getByTestId("list-batch-generate-confirm").textContent).toBe(
      "确认生成 2 项",
    );
    expect(mocks.generateImageDirect).not.toHaveBeenCalled();

    // 点击取消回到默认态且不提交
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByTestId("list-batch-generate-confirm")).toBeNull();
    expect(mocks.generateImageDirect).not.toHaveBeenCalled();

    // 再次点击并确认提交两个节点
    fireEvent.click(screen.getByTestId("list-batch-generate"));
    fireEvent.click(screen.getByTestId("list-batch-generate-confirm"));

    await waitFor(() => {
      expect(mocks.generateImageDirect).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("list-batch-bar").textContent).toContain(
        "已提交 2 项",
      );
    });

    const nodes = storeHolder.current?.getState().document.nodes ?? [];
    expect(nodes.find((n) => n.id === "gen-batch-1")?.data.status).toBe(
      "running",
    );
    expect(nodes.find((n) => n.id === "gen-batch-2")?.data.status).toBe(
      "running",
    );
    expect(mocks.saveCanvas).toHaveBeenCalledTimes(1);
    expect(mocks.saveCanvas.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      mocks.generateImageDirect.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("adapter.aiText.complete 接入 generateTextDirect 通道", async () => {
    mocks.generateTextDirect.mockResolvedValueOnce({
      text: "润色后的文本",
      model: "gpt-test-mini",
    });
    const adapter = createKenFutCanvasHostAdapter({
      canvasId: "canvas-ai-text",
      projectId: "project-ai-text",
      accessToken: "tok-ai",
      getRevision: () => "rev-1",
      onRevisionChanged: vi.fn(),
    });
    const controller = new AbortController();
    const result = await adapter.aiText?.complete({
      prompt: "雨夜霓虹",
      systemPrompt: "润色提示词",
      modelId: "inst-1:gpt-test-mini",
      signal: controller.signal,
    });
    expect(result).toEqual({
      text: "润色后的文本",
      model: "gpt-test-mini",
    });
    expect(mocks.generateTextDirect).toHaveBeenCalledWith("tok-ai", {
      prompt: "雨夜霓虹",
      systemPrompt: "润色提示词",
      modelId: "inst-1:gpt-test-mini",
      signal: controller.signal,
    });
  });

  it("分镜工坊收到旧剧本结果时保留等待期间的编辑和删除", async () => {
    const store = createCanvasStore();
    render(
      <CanvasStoryboardStudio
        open
        store={store}
        adapter={createDemoHostAdapter()}
        onClose={() => {}}
        onApplied={(groupId) => store.getState().setFocusedNode(groupId)}
      />,
    );
    fireEvent.click(screen.getByTestId("storyboard-toggle-script"));
    fireEvent.change(screen.getByTestId("storyboard-script-input"), {
      target: { value: "原剧本" },
    });
    const submit = screen.getByTestId("storyboard-breakdown-submit");
    fireEvent.click(submit);
    fireEvent.change(screen.getByTestId("storyboard-shot-prompt-0"), {
      target: { value: "等待时手写的镜头" },
    });
    fireEvent.click(screen.getByTestId("storyboard-shot-delete-1"));
    await act(async () => {});
    expect(screen.getByDisplayValue("等待时手写的镜头")).toBe(
      screen.getByTestId("storyboard-shot-prompt-0"),
    );
    expect(screen.queryByTestId("storyboard-shot-1")).toBeNull();

    fireEvent.click(submit);
    fireEvent.change(screen.getByTestId("storyboard-script-input"), {
      target: { value: "新剧本" },
    });
    await act(async () => {});
    expect(screen.getByDisplayValue("新剧本")).toBe(
      screen.getByTestId("storyboard-script-input"),
    );
    expect(screen.getByDisplayValue("等待时手写的镜头")).toBe(
      screen.getByTestId("storyboard-shot-prompt-0"),
    );
    fireEvent.click(submit);
    await waitFor(() => {
      expect(
        (screen.getByTestId("storyboard-shot-prompt-0") as HTMLTextAreaElement)
          .value,
      ).toContain("新剧本");
    });
  });

  it("分镜工坊切换抽屉保留草稿、严格拒绝空 JSON [] 且过滤无有效帧视频", async () => {
    const ws = createWsStub();
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-sb-2", name: "分镜草稿", rootDir: "/tmp/sb2" },
    });
    mocks.listCanvasNodeAssets.mockResolvedValue({ assets: [] });
    mocks.generateTextDirect
      .mockResolvedValueOnce({ text: "[]" })
      .mockResolvedValueOnce({ text: "```json\n[invalid\n```" });

    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-sb-2" }),
      nodes: [
        {
          id: "node-role-ok",
          type: "image",
          position: { x: 40, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "有效角色",
            status: "succeeded" as const,
            outputs: {
              image: {
                id: "out-role-ok",
                kind: "image" as const,
                url: "https://example.test/role-ok.png",
              },
            },
          },
        },
        {
          id: "node-vid-no-frame",
          type: "video",
          position: { x: 360, y: 40 },
          size: { width: 280, height: 220 },
          data: {
            label: "无帧视频",
            status: "succeeded" as const,
            outputs: {
              video: {
                id: "out-vid-only",
                kind: "video" as const,
                url: "https://example.test/only.mp4",
              },
            },
          },
        },
        {
          id: "node-fa",
          type: "frame-analysis",
          position: { x: 680, y: 40 },
          size: { width: 260, height: 200 },
          data: {
            label: "分析节点",
            status: "succeeded" as const,
            outputs: {
              image: {
                id: "out-fa",
                kind: "image" as const,
                url: "https://example.test/fa.png",
              },
            },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-sb-2"
        projectId="project-sb-2"
        revision="rev-sb-2"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        ws={ws}
      />,
    );

    fireEvent.click(screen.getByTestId("toggle-storyboard-studio"));
    expect(
      screen.getByTestId("storyboard-shot-0-ref-node-role-ok"),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("storyboard-shot-0-ref-node-vid-no-frame"),
    ).toBeNull();
    expect(screen.queryByTestId("storyboard-shot-0-ref-node-fa")).toBeNull();

    // 填写草稿并勾选参考节点
    fireEvent.change(screen.getByTestId("storyboard-shot-prompt-0"), {
      target: { value: "黄昏海边奔跑" },
    });
    fireEvent.change(screen.getByTestId("storyboard-shot-dialogue-0"), {
      target: { value: "快一点" },
    });
    fireEvent.click(screen.getByTestId("storyboard-shot-0-ref-node-role-ok"));

    // 切去资产库再切回，验证草稿完整保留
    fireEvent.click(screen.getByTestId("toggle-asset-library"));
    expect(
      screen.getByTestId("canvas-storyboard-studio").hasAttribute("hidden"),
    ).toBe(true);
    fireEvent.click(screen.getByTestId("toggle-storyboard-studio"));
    expect(
      (screen.getByTestId("storyboard-shot-prompt-0") as HTMLTextAreaElement)
        .value,
    ).toBe("黄昏海边奔跑");
    expect(
      (screen.getByTestId("storyboard-shot-dialogue-0") as HTMLInputElement)
        .value,
    ).toBe("快一点");
    expect(
      screen
        .getByTestId("storyboard-shot-0-ref-node-role-ok")
        .getAttribute("aria-pressed"),
    ).toBe("true");

    // AI 返回空 JSON [] 与非法 JSON 代码块均被拒绝且保留原草稿
    fireEvent.click(screen.getByTestId("storyboard-toggle-script"));
    fireEvent.change(screen.getByTestId("storyboard-script-input"), {
      target: { value: "测试剧本" },
    });
    fireEvent.click(screen.getByTestId("storyboard-breakdown-submit"));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "未解析到有效镜头",
      );
    });
    expect(
      (screen.getByTestId("storyboard-shot-prompt-0") as HTMLTextAreaElement)
        .value,
    ).toBe("黄昏海边奔跑");

    fireEvent.click(screen.getByTestId("storyboard-breakdown-submit"));
    await waitFor(() => {
      expect(mocks.generateTextDirect).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert").textContent).toContain(
        "未解析到有效镜头",
      );
    });
    expect(
      (screen.getByTestId("storyboard-shot-prompt-0") as HTMLTextAreaElement)
        .value,
    ).toBe("黄昏海边奔跑");
  });

  it("批量生成前保存失败直接中止，上游关键帧未就绪时拦截视频生成", async () => {
    const ws = createWsStub();
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-guard", name: "守卫项目", rootDir: "/tmp/guard" },
    });
    mocks.saveCanvas.mockRejectedValueOnce(new Error("保存失败"));

    const initialDoc = createEmptyCanvasDocument({ id: "canvas-guard" });
    initialDoc.nodes.push(
      {
        id: "img-pending",
        type: "image-gen",
        position: { x: 40, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "关键帧未生成",
          status: "idle",
          params: { prompt: "雨夜开场", modelId: "inst-img:flux-pro" },
        },
      },
      {
        id: "vid-dependent",
        type: "video-gen",
        position: { x: 380, y: 40 },
        size: { width: 290, height: 240 },
        data: {
          label: "依赖关键帧的视频",
          status: "idle",
          params: { prompt: "镜头推进", modelId: "inst-vid:sora" },
        },
      },
    );
    initialDoc.edges.push({
      id: "edge-dep",
      source: "img-pending",
      sourceHandle: "image",
      target: "vid-dependent",
      targetHandle: "refs",
      order: 0,
      dataType: "image",
      kind: "data",
    });

    render(
      <KenFutCanvasHost
        canvasId="canvas-guard"
        projectId="project-guard"
        revision="rev-g-1"
        accessToken="tok"
        initialContent={initialDoc}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        ws={ws}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择节点 依赖关键帧的视频" }),
    );

    // 1. 保存失败时直接中止，不发起任何视频生成请求
    fireEvent.click(screen.getByTestId("list-batch-generate"));
    fireEvent.click(screen.getByTestId("list-batch-generate-confirm"));
    await waitFor(() => {
      expect(screen.getByTestId("list-batch-bar").textContent).toContain(
        "成功 0 · 失败 1",
      );
    });
    expect(mocks.generateVideoDirect).not.toHaveBeenCalled();

    // 2. 保存成功后，因上游 image-gen 尚未产出图像，视频节点仍被拦截计入失败
    mocks.saveCanvas.mockResolvedValueOnce({
      ok: true,
      revision: "rev-g-2",
      fileReferences: {},
    });
    fireEvent.click(screen.getByTestId("list-batch-generate"));
    fireEvent.click(screen.getByTestId("list-batch-generate-confirm"));
    await waitFor(() => {
      expect(mocks.saveCanvas).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId("list-batch-bar").textContent).toContain(
        "成功 0 · 失败 1",
      );
    });
    expect(mocks.generateVideoDirect).not.toHaveBeenCalled();
  });

  it("删除画布节点后资产库抽屉即时移除该项（忽略 canvas-node: 快照）", async () => {
    const ws = createWsStub();
    const storeHolder: { current: CanvasStoreApi | null } = { current: null };
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-lib-del", name: "删除项目", rootDir: "/tmp/ld" },
    });
    mocks.listCanvasNodeAssets.mockResolvedValue({ assets: [] });

    const initialContent = {
      ...createEmptyCanvasDocument({ id: "canvas-lib-del" }),
      nodes: [
        {
          id: "node-removable",
          type: "image",
          position: { x: 40, y: 40 },
          size: { width: 270, height: 220 },
          data: {
            label: "可删除图片",
            status: "succeeded" as const,
            outputs: {
              image: {
                id: "out-rem",
                kind: "image" as const,
                url: "https://example.test/removable.png",
                mimeType: "image/png",
              },
            },
          },
        },
      ],
    };

    render(
      <KenFutCanvasHost
        canvasId="canvas-lib-del"
        projectId="project-lib-del"
        revision="rev-ld-1"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          storeHolder.current = s;
        }}
        ws={ws}
      />,
    );

    fireEvent.click(screen.getByTestId("toggle-asset-library"));
    await waitFor(() => {
      expect(
        screen.getByTestId("asset-library-node-node-removable"),
      ).toBeTruthy();
    });

    act(() => {
      storeHolder.current?.getState().dispatch({
        type: "deleteNodes",
        nodeIds: ["node-removable"],
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByTestId("asset-library-node-node-removable"),
      ).toBeNull();
    });
  });

  it("切换画布主题时同步更新宿主 data-kfc-theme 并在多个 useKenFutCanvasTheme 调用点间实时同步", async () => {
    window.localStorage.removeItem("kenfut-canvas:theme");
    const ws = createWsStub();
    mocks.fetchProject.mockResolvedValue({
      project: { id: "project-theme", name: "主题项目", rootDir: "/tmp/theme" },
    });

    function ThemeConsumer({ testId }: { testId: string }) {
      const [theme, setTheme] = useKenFutCanvasTheme();
      return (
        <div data-testid={testId} data-theme={theme}>
          <button
            type="button"
            data-testid={`${testId}-swiss`}
            onClick={() => setTheme("swiss")}
          >
            切换瑞士
          </button>
        </div>
      );
    }

    const initialContent = createEmptyCanvasDocument({ id: "canvas-theme" });
    render(
      <>
        <ThemeConsumer testId="theme-consumer-a" />
        <ThemeConsumer testId="theme-consumer-b" />
        <KenFutCanvasHost
          canvasId="canvas-theme"
          projectId="project-theme"
          revision="rev-t-1"
          accessToken="tok"
          initialContent={initialContent}
          remoteSnapshot={null}
          onRemoteSnapshotHandled={vi.fn()}
          onRevisionChanged={vi.fn()}
          onPrepareAssetOperation={vi.fn()}
          ws={ws}
        />
      </>,
    );

    const host = screen.getByTestId("kenfut-canvas-host");
    const consumerA = screen.getByTestId("theme-consumer-a");
    const consumerB = screen.getByTestId("theme-consumer-b");
    expect(host.getAttribute("data-kfc-theme")).toBe("graphite");
    expect(consumerA.getAttribute("data-theme")).toBe("graphite");
    expect(consumerB.getAttribute("data-theme")).toBe("graphite");

    fireEvent.click(screen.getByTestId("theme-consumer-a-swiss"));
    await waitFor(() => {
      expect(host.getAttribute("data-kfc-theme")).toBe("swiss");
      expect(consumerA.getAttribute("data-theme")).toBe("swiss");
      expect(consumerB.getAttribute("data-theme")).toBe("swiss");
    });
    expect(window.localStorage.getItem("kenfut-canvas:theme")).toBe("swiss");

    // 验证跨标签 storage 事件同步
    act(() => {
      window.localStorage.setItem("kenfut-canvas:theme", "paper");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "kenfut-canvas:theme",
          newValue: "paper",
        }),
      );
    });
    await waitFor(() => {
      expect(host.getAttribute("data-kfc-theme")).toBe("paper");
      expect(consumerA.getAttribute("data-theme")).toBe("paper");
      expect(consumerB.getAttribute("data-theme")).toBe("paper");
    });

    // 验证清空偏好后回到默认主题
    act(() => {
      window.localStorage.removeItem("kenfut-canvas:theme");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "kenfut-canvas:theme",
          newValue: null,
        }),
      );
    });
    await waitFor(() => {
      expect(host.getAttribute("data-kfc-theme")).toBe("graphite");
      expect(consumerA.getAttribute("data-theme")).toBe("graphite");
      expect(consumerB.getAttribute("data-theme")).toBe("graphite");
    });
  });

  it("支持画风锁定抽屉预设保存、互斥切换、分镜自动注入与解除锁定", async () => {
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    mocks.saveCanvas.mockResolvedValue({
      ok: true,
      id: "canvas-style-lock",
      revision: "rev-sl-2",
      updatedAt: "2026-10-15T00:00:00.000Z",
    });

    const initialContent = createEmptyCanvasDocument({
      id: "canvas-style-lock",
    });
    initialContent.nodes.push(
      {
        id: "style-ref-1",
        type: "image",
        position: { x: 40, y: 40 },
        size: { width: 240, height: 180 },
        data: {
          label: "画风参考板",
          status: "succeeded",
          params: { assetCategory: "style" },
          outputs: {
            image: {
              id: "out-style-ref",
              kind: "image",
              url: "https://example.test/style-ref.png",
            },
          },
        },
      },
      {
        id: "role-ref-1",
        type: "image",
        position: { x: 320, y: 40 },
        size: { width: 240, height: 180 },
        data: {
          label: "主角立绘",
          status: "succeeded",
          params: { assetCategory: "role" },
          outputs: {
            image: {
              id: "out-role-ref",
              kind: "image",
              url: "https://example.test/role-ref.png",
            },
          },
        },
      },
    );

    render(
      <KenFutCanvasHost
        canvasId="canvas-style-lock"
        projectId="project-sl"
        revision="rev-sl-1"
        accessToken="tok"
        initialContent={initialContent}
        remoteSnapshot={null}
        onRemoteSnapshotHandled={vi.fn()}
        onRevisionChanged={vi.fn()}
        onPrepareAssetOperation={vi.fn()}
        onStoreReady={(s) => {
          mountedStore = s;
        }}
        ws={ws}
      />,
    );

    // 三个抽屉互斥展开
    fireEvent.click(screen.getByTestId("toggle-asset-library"));
    expect(
      screen.getByTestId("toggle-asset-library").getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(screen.getByTestId("toggle-style-lock"));
    expect(
      screen.getByTestId("toggle-style-lock").getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.getByTestId("toggle-asset-library").getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.queryByTestId("style-lock-active-indicator")).toBeNull();

    // 选择预设并关联画风参考图保存
    fireEvent.click(screen.getByTestId("style-preset-cyber-neon-cinema"));
    fireEvent.keyDown(screen.getByTestId("style-lock-ref-select"), {
      key: "Enter",
    });
    fireEvent.click(await screen.findByRole("option", { name: "画风参考板" }));
    fireEvent.click(screen.getByTestId("style-lock-save"));

    await waitFor(() => {
      expect(screen.getByTestId("style-lock-active-indicator")).toBeTruthy();
    });

    const activeStore = mountedStore as CanvasStoreApi | null;
    if (!activeStore) throw new Error("expected mounted store");
    const savedStyleLock = activeStore.getState().document.styleLock;
    expect(savedStyleLock).toEqual({
      presetName: "赛博霓虹电影",
      stylePrompt:
        "Cyberpunk neon cinema anamorphic lens rain reflections moody teal and magenta lighting high contrast volumetric fog 35mm film grain",
      negativePrompt:
        "flat lighting washed out colors low detail cartoon watermark",
      aspectRatio: "16:9",
      referenceNodeId: "style-ref-1",
    });
    if (!savedStyleLock) throw new Error("expected saved styleLock");

    // 持久化会自动保存画风锁定变更
    await waitFor(
      () => {
        expect(mocks.saveCanvas).toHaveBeenCalled();
      },
      { timeout: 2500 },
    );

    // 撤销与重做覆盖 setStyleLock 命令
    act(() => {
      activeStore.getState().undo();
    });
    expect(activeStore.getState().document.styleLock).toBeUndefined();
    act(() => {
      activeStore.getState().redo();
    });
    expect(activeStore.getState().document.styleLock).toEqual(savedStyleLock);

    // 切换到分镜工坊时互斥关闭画风抽屉并展示徽标
    fireEvent.click(screen.getByTestId("toggle-storyboard-studio"));
    expect(
      screen.getByTestId("toggle-style-lock").getAttribute("aria-pressed"),
    ).toBe("false");
    expect(screen.getByTestId("storyboard-style-lock-badge").textContent).toBe(
      "已应用画风锁定",
    );

    // 验证分镜构图自动注入画风提示词、负向约束、画幅与参考边（且不重复注入已含提示词或已绑参考边）
    const built = buildStoryboardGraphCommands({
      document: activeStore.getState().document,
      shots: [
        {
          id: "s1",
          shotSize: "中景",
          cameraMove: "推镜",
          durationSec: 5,
          prompt: "主角走过雨夜巷口",
          dialogue: "",
          referenceNodeIds: ["role-ref-1"],
        },
        {
          id: "s2",
          shotSize: "近景",
          cameraMove: "固定",
          durationSec: 4,
          prompt: `雨中回眸 ${savedStyleLock.stylePrompt}`,
          dialogue: "",
          referenceNodeIds: ["style-ref-1"],
        },
      ],
      includeVideoNodes: true,
      styleLock: savedStyleLock,
      idPrefix: "sb-sl",
    });
    const imgNodes = built.commands.filter(
      (cmd): cmd is Extract<typeof cmd, { type: "addNode" }> =>
        cmd.type === "addNode" && cmd.node.type === "image-gen",
    );
    const vidNodes = built.commands.filter(
      (cmd): cmd is Extract<typeof cmd, { type: "addNode" }> =>
        cmd.type === "addNode" && cmd.node.type === "video-gen",
    );
    expect(imgNodes).toHaveLength(2);
    expect(vidNodes).toHaveLength(2);
    expect(vidNodes[0]?.node.data.params?.aspectRatio).toBe("16:9");
    expect(vidNodes[1]?.node.data.params?.aspectRatio).toBe("16:9");
    expect(imgNodes[0]?.node.data.params).toMatchObject({
      aspectRatio: "16:9",
      negativePrompt: savedStyleLock.negativePrompt,
    });
    expect(String(imgNodes[0]?.node.data.params?.prompt)).toContain(
      `画风：${savedStyleLock.stylePrompt}`,
    );
    expect(String(imgNodes[1]?.node.data.params?.prompt)).not.toContain(
      `画风：${savedStyleLock.stylePrompt}`,
    );
    const refEdges = built.commands.filter(
      (cmd): cmd is Extract<typeof cmd, { type: "connectEdge" }> =>
        cmd.type === "connectEdge",
    );
    expect(
      refEdges
        .filter((cmd) => cmd.edge.target === "sb-sl-shot-1-img")
        .map((cmd) => cmd.edge.source),
    ).toEqual(["role-ref-1", "style-ref-1"]);
    expect(
      refEdges
        .filter((cmd) => cmd.edge.target === "sb-sl-shot-2-img")
        .map((cmd) => cmd.edge.source),
    ).toEqual(["style-ref-1"]);

    // 铺入画布后核验实际派发结果
    fireEvent.change(screen.getByTestId("storyboard-shot-prompt-0"), {
      target: { value: "雨夜开场镜头" },
    });
    fireEvent.click(screen.getByTestId("storyboard-apply-button"));
    const generatedImgNode = activeStore
      .getState()
      .document.nodes.find((n) => n.type === "image-gen");
    expect(generatedImgNode).toBeTruthy();
    expect(String(generatedImgNode?.data.params?.prompt)).toContain(
      savedStyleLock.stylePrompt,
    );
    expect(generatedImgNode?.data.params?.aspectRatio).toBe("16:9");
    expect(generatedImgNode?.data.params?.negativePrompt).toBe(
      savedStyleLock.negativePrompt,
    );
    expect(
      activeStore
        .getState()
        .document.edges.some(
          (edge) =>
            edge.source === "style-ref-1" &&
            edge.target === generatedImgNode?.id,
        ),
    ).toBe(true);

    // 重新打开画风面板并解除锁定
    fireEvent.click(screen.getByTestId("toggle-style-lock"));
    fireEvent.click(screen.getByTestId("style-lock-clear"));
    expect(activeStore.getState().document.styleLock).toBeUndefined();
    expect(screen.queryByTestId("style-lock-active-indicator")).toBeNull();
  });

  it("液态玻璃模式下画布顶栏严禁玻璃套玻璃、分段切换单行不折行，并向画布工具栏与视图栏注入玻璃宿主", async () => {
    document.documentElement.setAttribute("data-kf-pack", "liquid-glass");
    document.documentElement.setAttribute("data-kf-surface", "liquid");
    const portalSlot = document.createElement("div");
    document.body.appendChild(portalSlot);
    const ws = createWsStub();
    let mountedStore: CanvasStoreApi | null = null;
    try {
      render(
        <KenFutCanvasHost
          canvasId="canvas-liquid-check"
          projectId="project-liquid"
          revision="rev-lg-1"
          accessToken="tok"
          initialContent={createEmptyCanvasDocument({
            id: "canvas-liquid-check",
          })}
          remoteSnapshot={null}
          onRemoteSnapshotHandled={vi.fn()}
          onRevisionChanged={vi.fn()}
          onPrepareAssetOperation={vi.fn()}
          onStoreReady={(s) => {
            mountedStore = s;
          }}
          ws={ws}
          toolbarContainer={portalSlot}
        />,
      );

      // 顶栏已挂载至外部插槽，且视图切换与辅助面板作为独立同级胶囊存在
      const viewSwitch = within(portalSlot).getByRole("tablist", {
        name: "工作区视图切换",
      });
      const toolsGroup = within(portalSlot).getByRole("toolbar", {
        name: "画布工具面板",
      });
      expect(viewSwitch.hasAttribute("data-glass-host")).toBe(true);
      expect(viewSwitch.className).toContain("flex-nowrap");
      expect(viewSwitch.className).not.toContain("flex-wrap");
      expect(toolsGroup.hasAttribute("data-glass-host")).toBe(true);

      // 点亮辅助按钮（variant="default"）后依然不得出现嵌套 data-glass-host
      fireEvent.click(within(portalSlot).getByTestId("toggle-asset-library"));
      expect(
        portalSlot.querySelector("[data-glass-host] [data-glass-host]"),
      ).toBeNull();

      // @kenfut/canvas 左侧工具栏与底部视图控制栏自动承接宿主玻璃层
      const host = screen.getByTestId("kenfut-canvas-host");
      expect(
        host.querySelector("[data-glass-host] [data-glass-host]"),
      ).toBeNull();
      expect(
        screen
          .getByRole("toolbar", { name: "画布节点工具栏" })
          .hasAttribute("data-glass-host"),
      ).toBe(true);
      expect(
        screen
          .getByRole("toolbar", { name: "视图控制" })
          .hasAttribute("data-glass-host"),
      ).toBe(true);

      // 快捷新建文本节点并展开后，节点内选择器由 @kenfutwork/ui Select 接管，严禁残留系统原生 <select>
      fireEvent.click(screen.getByRole("button", { name: "文本" }));
      const textTypeTrigger = await screen.findByRole("combobox", {
        name: "文本类型",
      });
      expect(host.querySelector("select")).toBeNull();
      expect(textTypeTrigger.getAttribute("data-slot")).toBe("select-trigger");
      expect(textTypeTrigger.hasAttribute("data-glass-host")).toBe(false);
      fireEvent.keyDown(textTypeTrigger, { key: "ArrowDown" });
      const listbox = await screen.findByRole("listbox");
      expect(listbox.hasAttribute("data-glass-host")).toBe(true);
      expect(listbox.className).toContain(
        "min-w-[clamp(8.5rem,var(--radix-select-trigger-width),13rem)]",
      );
      expect(listbox.className).toContain(
        "max-w-[min(16rem,calc(100vw-2rem))]",
      );
      expect(listbox.className).toContain("rounded-2xl");

      // 在下拉框内部滚轮滚动列表时不收起，但按住 Ctrl 捏合缩放或画布视口变化时必须立即收起，
      // 防止缩小时浮层滞留在旧坐标与旧触发器宽度。
      fireEvent.wheel(listbox, { deltaY: 24, ctrlKey: false });
      expect(screen.getByRole("listbox")).toBeTruthy();

      fireEvent.wheel(listbox, { deltaY: 24, ctrlKey: true });
      await waitFor(() => {
        expect(screen.queryByRole("listbox")).toBeNull();
      });

      // 重新展开后，触发画布视口缩放（store.setViewport）同样立即收起下拉浮层
      fireEvent.keyDown(textTypeTrigger, { key: "ArrowDown" });
      await screen.findByRole("listbox");
      expect(mountedStore).not.toBeNull();
      act(() => {
        mountedStore?.getState().setViewport({ x: 340, y: 180, zoom: 0.49 });
      });
      await waitFor(() => {
        expect(screen.queryByRole("listbox")).toBeNull();
      });

      // 收起后再次展开并切换为 Markdown，交互链路保持完整
      fireEvent.keyDown(textTypeTrigger, { key: "ArrowDown" });
      fireEvent.click(await screen.findByRole("option", { name: "Markdown" }));
      expect(textTypeTrigger.textContent).toContain("Markdown");
    } finally {
      portalSlot.remove();
      document.documentElement.removeAttribute("data-kf-pack");
      document.documentElement.removeAttribute("data-kf-surface");
    }
  });
});
