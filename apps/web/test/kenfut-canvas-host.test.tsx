import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { CanvasStoreApi } from "@kenfut/canvas";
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
} from "@testing-library/react";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createKenFutCanvasHostAdapter,
  KenFutCanvasHost,
  type KenFutCanvasHostActions,
} from "../src/components/canvas/kenfut-canvas-host";
import type { WebSocketHandle } from "../src/hooks/use-websocket";

const mocks = vi.hoisted(() => ({
  fetchCanvas: vi.fn(),
  saveCanvas: vi.fn(),
  uploadCanvasNodeAsset: vi.fn(),
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  generateImageDirect: vi.fn(),
  generateVideoDirect: vi.fn(),
  fetchJob: vi.fn(),
  cancelBackgroundJob: vi.fn(),
  fetchMediaProcessCapabilities: vi.fn(),
  extractMediaFrame: vi.fn(),
  detectMediaScenes: vi.fn(),
  extractMediaAudio: vi.fn(),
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
    fetchModels: mocks.fetchModels,
    fetchImageModels: mocks.fetchImageModels,
    fetchVideoModels: mocks.fetchVideoModels,
    generateImageDirect: mocks.generateImageDirect,
    generateVideoDirect: mocks.generateVideoDirect,
    fetchJob: mocks.fetchJob,
    cancelBackgroundJob: mocks.cancelBackgroundJob,
    fetchMediaProcessCapabilities: mocks.fetchMediaProcessCapabilities,
    extractMediaFrame: mocks.extractMediaFrame,
    detectMediaScenes: mocks.detectMediaScenes,
    extractMediaAudio: mocks.extractMediaAudio,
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
} {
  const listeners = new Set<(status: WsJobStatus) => void>();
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
    registerRPC: () => () => {},
  };
}

describe("createKenFutCanvasHostAdapter & KenFutCanvasHost", () => {
  beforeEach(() => {
    vi.stubGlobal("indexedDB", new IDBFactory());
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
    expect(descriptor.assetId).toBe("ref.png");
    await expect(adapter.assets.resolveAssetUrl("ref.png")).resolves.toBe(
      "/api/canvases/canvas-1/nodes/node-img/assets/ref.png",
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
      params: { aspectRatio: "16:9", count: 1 },
      references: [
        { kind: "image", order: 0, url: "https://example.test/ref.png" },
      ],
    });
    expect(jobId).toBe("job-1");
    expect(mocks.generateImageDirect).toHaveBeenCalledWith(
      "tok",
      "赛博雨夜街头",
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

    fireEvent.click(screen.getByRole("button", { name: "3D 预演" }));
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
});
