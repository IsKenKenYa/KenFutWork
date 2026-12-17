import { createCanvasStore, createEmptyCanvasDocument } from "@kenfut/canvas";
import type { BackgroundJob, WsJobStatus } from "@kenfutwork/shared";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCanvasGenerationJobs } from "../src/hooks/use-canvas-generation-jobs";

const mocks = vi.hoisted(() => ({
  fetchJob: vi.fn(),
  cancelBackgroundJob: vi.fn(),
}));

vi.mock("../src/lib/server-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/server-api")>();
  return {
    ...actual,
    fetchJob: mocks.fetchJob,
    cancelBackgroundJob: mocks.cancelBackgroundJob,
  };
});

const canvasId = "aaaaaaaa-1111-4111-8111-111111111111";
const projectId = "bbbbbbbb-1111-4111-8111-111111111111";
const jobId = "dddddddd-1111-4111-8111-111111111111";

function generationJob(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: jobId,
    instance_id: "eeeeeeee-1111-4111-8111-111111111111",
    canvas_id: canvasId,
    project_id: projectId,
    session_id: null,
    thread_id: null,
    queue_name: "image_generation",
    job_type: "image_generation",
    payload: { generator_id: "gen-1", requested_count: 1 },
    status: "running",
    provider_job_id: "provider-job",
    result: null,
    error_code: null,
    error_message: null,
    attempt_count: 0,
    max_attempts: 3,
    created_by_client_id: null,
    created_at: "2026-10-15T00:00:00.000Z",
    updated_at: "2026-10-15T00:00:00.000Z",
    started_at: "2026-10-15T00:00:00.000Z",
    completed_at: null,
    failed_at: null,
    canceled_at: null,
    ...overrides,
  };
}

function Harness(props: Parameters<typeof useCanvasGenerationJobs>[0]) {
  useCanvasGenerationJobs(props);
  return null;
}

describe("useCanvasGenerationJobs", () => {
  beforeEach(() => {
    mocks.fetchJob.mockReset();
    mocks.cancelBackgroundJob.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("resumes active node job on reload and updates outputs + history on completion", async () => {
    const store = createCanvasStore({
      initialDocument: {
        ...createEmptyCanvasDocument({ id: canvasId }),
        nodes: [
          {
            id: "gen-1",
            type: "image-gen",
            position: { x: 0, y: 0 },
            data: {
              label: "生图节点",
              status: "running",
              activeJobId: jobId,
              params: { prompt: "海边霓虹" },
            },
          },
        ],
      },
    });
    const refresh = vi.fn(async () => {});
    mocks.fetchJob.mockResolvedValue({
      job: generationJob({
        status: "succeeded",
        completed_at: "2026-10-15T00:01:00.000Z",
        result: {
          outputs: [
            {
              asset_id: "asset-1",
              object_path: "oss://assets/1.png",
              signed_url: "https://example.test/1.png",
              mime_type: "image/png",
              width: 1024,
              height: 576,
            },
          ],
        },
      }),
    });

    render(
      <Harness
        store={store}
        canvasId={canvasId}
        projectId={projectId}
        accessToken="token"
        refresh={refresh}
      />,
    );

    await waitFor(() =>
      expect(store.getState().document.nodes[0]?.data.status).toBe("succeeded"),
    );
    expect(store.getState().document.nodes[0]?.data.outputs?.image?.url).toBe(
      "https://example.test/1.png",
    );
    expect(store.getState().document.nodes[0]?.data.history?.length).toBe(1);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("forwards cancelRequested to cancelBackgroundJob and skips jobs actively awaited", async () => {
    const awaitedId = "cccccccc-1111-4111-8111-111111111111";
    const store = createCanvasStore({
      initialDocument: {
        ...createEmptyCanvasDocument({ id: canvasId }),
        nodes: [
          {
            id: "gen-cancel",
            type: "video-gen",
            position: { x: 0, y: 0 },
            data: {
              status: "running",
              activeJobId: jobId,
              cancelRequested: true,
            },
          },
          {
            id: "gen-awaited",
            type: "image-gen",
            position: { x: 300, y: 0 },
            data: {
              status: "running",
              activeJobId: awaitedId,
            },
          },
        ],
      },
    });
    const activeAwaitedJobIds = new Set([awaitedId]);
    mocks.fetchJob.mockResolvedValue({
      job: generationJob({ status: "running", job_type: "video_generation" }),
    });
    mocks.cancelBackgroundJob.mockResolvedValue(
      generationJob({ status: "canceled" }),
    );

    render(
      <Harness
        store={store}
        canvasId={canvasId}
        projectId={projectId}
        accessToken="token"
        activeAwaitedJobIds={activeAwaitedJobIds}
        refresh={async () => {}}
      />,
    );

    await waitFor(() =>
      expect(mocks.cancelBackgroundJob).toHaveBeenCalledWith("token", jobId),
    );
    expect(mocks.fetchJob).not.toHaveBeenCalledWith("token", awaitedId);
  });

  it("rejects mismatched canvas/project jobs and ignores late responses for deleted nodes", async () => {
    let listener: ((status: WsJobStatus) => void) | undefined;
    const store = createCanvasStore({
      initialDocument: {
        ...createEmptyCanvasDocument({ id: canvasId }),
        nodes: [
          {
            id: "gen-mismatch",
            type: "image-gen",
            position: { x: 0, y: 0 },
            data: {
              status: "queued",
              activeJobId: jobId,
            },
          },
        ],
      },
    });
    mocks.fetchJob.mockResolvedValue({
      job: generationJob({
        canvas_id: "99999999-1111-4111-8111-111111111111",
        status: "succeeded",
      }),
    });

    render(
      <Harness
        store={store}
        canvasId={canvasId}
        projectId={projectId}
        accessToken="token"
        onJobStatus={(cb) => {
          listener = cb;
          return () => {
            listener = undefined;
          };
        }}
        refresh={async () => {}}
      />,
    );

    await waitFor(() =>
      expect(store.getState().document.nodes[0]?.data.status).toBe("failed"),
    );
    expect(store.getState().document.nodes[0]?.data.error).toContain(
      "任务归属与当前画布不一致",
    );

    store.getState().dispatch({
      type: "deleteNodes",
      nodeIds: ["gen-mismatch"],
    });
    listener?.({
      type: "job.status",
      jobId,
      jobType: "image_generation",
      status: "succeeded",
      updatedAt: new Date().toISOString(),
    });
    expect(store.getState().document.nodes).toHaveLength(0);
  });
});
