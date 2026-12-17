import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCanvasNodeAssetStore } from "../canvas/node-asset-store.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import type { LocalActor } from "../local-instance/types.js";
import {
  createPersistenceFromRunner,
  type PostgresQueryRunner,
} from "../persistence/providers/postgres.js";
import { createInProcessQueue } from "../queue/providers/in-process.js";
import type { UploadService } from "../uploads/upload-service.js";
import {
  JobInputError,
  persistJobInputs,
  resolveJobMediaInputs,
} from "./job-inputs.js";
import { createJobService } from "./job-service.js";
import { createJobRepository } from "./repository.js";

const ACTOR: LocalActor = {
  instanceId: "instance-1",
  accessClientId: "client-1",
};

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function createInMemoryUploadService() {
  const stored = new Map<
    string,
    {
      bytes: Uint8Array;
      mimeType: string;
      fileName: string;
      projectId?: string;
    }
  >();
  let nextId = 1;
  const service: UploadService = {
    async uploadFile(_actor, input) {
      const id = `asset-id-${nextId++}`;
      stored.set(id, {
        bytes: new Uint8Array(input.fileBuffer),
        mimeType: input.mimeType,
        fileName: input.fileName,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      });
      return {
        asset: {
          id,
          instanceId: ACTOR.instanceId,
          projectId: input.projectId ?? null,
          bucket: input.bucket,
          objectPath: `test/${input.fileName}`,
          mimeType: input.mimeType,
          byteSize: input.fileBuffer.byteLength,
          createdAt: new Date().toISOString(),
        },
        url: `https://example.test/${id}`,
      };
    },
    async getAssetUrl(_actor, assetId) {
      if (!stored.has(assetId)) throw new Error("not found");
      return `https://example.test/${assetId}`;
    },
    async readAsset(_actor, assetId) {
      const item = stored.get(assetId);
      if (!item) throw new Error("not found");
      return { bytes: item.bytes, mimeType: item.mimeType };
    },
    async deleteAsset(_actor, assetId) {
      stored.delete(assetId);
    },
  };
  return { service, stored };
}

describe("persistJobInputs 画布节点资产解析", () => {
  it("将 /api/canvases/.../nodes/.../assets/... 与回环地址读入持久化上传并返回 asset:// 引用", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "kfw-job-inputs-"));
    tempDirs.push(projectRoot);
    const assetStore = createCanvasNodeAssetStore({ projectRoot });
    const maskBytes = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4]);
    const refBytes = new Uint8Array([137, 80, 78, 71, 5, 6, 7, 8]);
    const maskSaved = await assetStore.saveAsset("canvas-1", "node-a", {
      bytes: maskBytes,
      mimeType: "image/png",
      filename: "mask.png",
    });
    const refSaved = await assetStore.saveAsset("canvas-1", "node-b", {
      bytes: refBytes,
      mimeType: "image/webp",
      filename: "ref.webp",
    });

    const { service: uploads, stored } = createInMemoryUploadService();
    const readCanvasNodeAsset = async (
      actor: LocalActor,
      canvasId: string,
      nodeId: string,
      assetName: string,
    ) => {
      expect(actor).toEqual(ACTOR);
      return assetStore.readAsset(canvasId, nodeId, assetName);
    };

    const persisted = await persistJobInputs(
      ACTOR,
      {
        prompt: "inpaint",
        input_images: [`http://127.0.0.1:3001${refSaved.url}`],
        mask_url: maskSaved.url,
      },
      uploads,
      "proj-1",
      readCanvasNodeAsset,
    );

    expect(persisted.payload.mask_url).toMatch(/^asset:\/\/asset-id-\d+$/);
    expect(persisted.payload.input_images).toEqual([
      expect.stringMatching(/^asset:\/\/asset-id-\d+$/),
    ]);
    expect(stored.size).toBe(2);

    const resolved = await resolveJobMediaInputs(
      {
        id: "job-1",
        instance_id: ACTOR.instanceId,
        file_target: null,
        project_id: "proj-1",
        canvas_id: "canvas-1",
        session_id: null,
        thread_id: null,
        queue_name: "image_generation_jobs",
        job_type: "image_generation",
        status: "queued",
        payload: persisted.payload,
        result: null,
        error_code: null,
        error_message: null,
        attempt_count: 0,
        max_attempts: 3,
        provider_job_id: null,
        created_by_client_id: ACTOR.accessClientId,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        started_at: null,
        completed_at: null,
        failed_at: null,
        canceled_at: null,
      },
      uploads,
    );

    expect(resolved.maskUrl).toBe(
      `data:image/png;base64,${Buffer.from(maskBytes).toString("base64")}`,
    );
    expect(resolved.inputImages).toEqual([
      `data:image/webp;base64,${Buffer.from(refBytes).toString("base64")}`,
    ]);
  });

  it("未识别的相对 /api/... 路径立即抛出 JobInputError，不回落为 Base64 解码", async () => {
    const { service: uploads } = createInMemoryUploadService();
    await expect(
      persistJobInputs(
        ACTOR,
        { mask_url: "/api/unknown/resource.png" },
        uploads,
      ),
    ).rejects.toThrow(JobInputError);
    await expect(
      persistJobInputs(
        ACTOR,
        { input_images: ["http://localhost:3001/api/projects/1/file"] },
        uploads,
      ),
    ).rejects.toThrow(JobInputError);
  });

  it("画布节点资产不存在时抛出 JobInputError", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "kfw-job-inputs-"));
    tempDirs.push(projectRoot);
    const assetStore = createCanvasNodeAssetStore({ projectRoot });
    const { service: uploads } = createInMemoryUploadService();
    await expect(
      persistJobInputs(
        ACTOR,
        { mask_url: "/api/canvases/canvas-1/nodes/node-a/assets/missing.png" },
        uploads,
        undefined,
        (_actor, canvasId, nodeId, assetName) =>
          assetStore.readAsset(canvasId, nodeId, assetName),
      ),
    ).rejects.toThrow(JobInputError);
  });

  it("保留以 /9j/ 开头的裸 JPEG Base64 参考图兼容路径", async () => {
    const { service: uploads, stored } = createInMemoryUploadService();
    const rawJpegBase64 = Buffer.from([0xff, 0xd8, 0xff, 0xe0]).toString(
      "base64",
    );
    expect(rawJpegBase64.startsWith("/9j/")).toBe(true);

    const persisted = await persistJobInputs(
      ACTOR,
      { input_images: [rawJpegBase64] },
      uploads,
    );
    expect(persisted.payload.input_images).toEqual([
      expect.stringMatching(/^asset:\/\/asset-id-\d+$/),
    ]);
    expect(stored.size).toBe(1);
  });

  it("createJobService.createJobs 透传 readCanvasNodeAsset 使 mask_url 正常入队", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "kfw-job-inputs-"));
    tempDirs.push(projectRoot);
    const assetStore = createCanvasNodeAssetStore({ projectRoot });
    const maskSaved = await assetStore.saveAsset("canvas-1", "node-mask", {
      bytes: new Uint8Array([137, 80, 78, 71, 9, 8]),
      mimeType: "image/png",
      filename: "mask.png",
    });
    const { service: uploads } = createInMemoryUploadService();

    const now = new Date().toISOString();
    let insertedPayload: Record<string, unknown> | undefined;
    const runner: PostgresQueryRunner = {
      async query(text, values) {
        if (text.includes("from public.background_jobs")) {
          return { rowCount: 0, rows: [] };
        }
        if (text.includes("insert into public.background_jobs")) {
          const payloadJson = values.find(
            (value): value is string =>
              typeof value === "string" &&
              value.includes("_generation_execution"),
          );
          if (!payloadJson) {
            throw new Error("missing payload json in insert values");
          }
          insertedPayload = JSON.parse(payloadJson) as Record<string, unknown>;
          return {
            rowCount: 1,
            rows: [
              {
                id: "job-created-1",
                instance_id: ACTOR.instanceId,
                file_target: null,
                project_id: "proj-1",
                canvas_id: "canvas-1",
                session_id: null,
                thread_id: null,
                queue_name: "image_generation_jobs",
                job_type: "image_generation",
                status: "queued",
                payload: insertedPayload,
                result: null,
                error_code: null,
                error_message: null,
                attempt_count: 0,
                max_attempts: 3,
                provider_job_id: null,
                created_by_client_id: ACTOR.accessClientId,
                created_at: now,
                updated_at: now,
                started_at: null,
                completed_at: null,
                failed_at: null,
                canceled_at: null,
              },
            ],
          };
        }
        return { rowCount: 0, rows: [] };
      },
      async acquire() {
        return {
          query: (text, values) => runner.query(text, values),
          release: () => {},
        };
      },
      async acquireSession() {
        throw new Error("unused");
      },
      async end() {},
    };
    const queue = createInProcessQueue();
    const localInstance = createLocalInstanceService({
      repository: { ensure: async () => ACTOR.instanceId },
      dataDir: projectRoot,
    });

    const jobService = createJobService({
      generationTargets: {
        withOriginLock: async (_job, operation) =>
          operation(new AbortController().signal),
        prepareOrigin: async () => ({ kind: "standalone" }),
        resolve: async () => null,
      },
      queue,
      uploads,
      readCanvasNodeAsset: (_actor, canvasId, nodeId, assetName) =>
        assetStore.readAsset(canvasId, nodeId, assetName),
      repository: createJobRepository(createPersistenceFromRunner(runner)),
      localInstance,
    });

    const jobs = await jobService.createJobs(
      ACTOR,
      {
        requestId: "req-mask-1",
        jobType: "image_generation",
        payload: {
          prompt: "edit mask",
          model: "gpt-image-1",
          mask_url: maskSaved.url,
        },
      },
      [1],
    );

    expect(jobs).toHaveLength(1);
    expect(insertedPayload?.mask_url).toMatch(/^asset:\/\/asset-id-\d+$/);
  });
});
