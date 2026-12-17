import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  type BackgroundJob,
  mediaDriverVersionSchema,
} from "@kenfutwork/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { previewMediaDriverSource } from "../media-drivers/preview.js";
import { executeJobCancellation } from "./job-cancellation.js";
import type { ExecutorContext } from "./job-executor.js";

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    ),
  );
});

async function startHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>,
): Promise<{ origin: string }> {
  const server = createServer((req, res) => {
    void handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Server failed");
  return { origin: `http://127.0.0.1:${addr.port}` };
}

function makeMediaDriverJob(
  overrides: Partial<BackgroundJob> = {},
): BackgroundJob {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    instance_id: "44444444-4444-4444-8444-444444444444",
    project_id: null,
    canvas_id: null,
    session_id: null,
    thread_id: null,
    queue_name: "media",
    job_type: "image_generation",
    status: "queued",
    payload: {},
    provider_job_id: "remote-1",
    result: null,
    error_code: null,
    error_message: null,
    attempt_count: 1,
    max_attempts: 3,
    created_by_client_id: null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    started_at: null,
    completed_at: null,
    failed_at: null,
    canceled_at: null,
    ...overrides,
  };
}

function makeExecutorCtx(
  saveCancellation: ExecutorContext["jobService"]["saveCancellation"],
  resolveFrozenExecution: NonNullable<
    ExecutorContext["mediaDrivers"]
  >["resolveFrozenExecution"],
): ExecutorContext {
  return {
    jobService: { saveCancellation } as never,
    uploads: {} as never,
    projectFiles: {} as never,
    generationTargets: {} as never,
    queue: {} as never,
    env: {} as never,
    assetWriter: {} as never,
    blob: {} as never,
    queueName: "media",
    msgId: 1,
    renewVt: async () => {},
    retryBaseDelayMs: 1000,
    mediaDrivers: { resolveFrozenExecution } as never,
  };
}

describe("executeJobCancellation（媒体驱动取消路径）", () => {
  it("携带 _media_driver 且缺少 provider_config_revision 时仍按冻结版本调用 cancelAsync", async () => {
    let canceledHandle: unknown = null;
    const server = await startHttpServer(async (req, res) => {
      if (req.url === "/cancel") {
        let raw = "";
        for await (const chunk of req) raw += String(chunk);
        canceledHandle = JSON.parse(raw);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const source = `
export const manifest = {
  apiVersion: 1,
  id: "cancel-driver",
  version: "1.0.0",
  name: "取消测试驱动",
  origins: ["${server.origin}"],
  connectionFields: [],
  models: [{ id: "m1", name: "M1", capability: "image", execution: "async", parameters: [] }]
};
export async function submit() {
  return { state: "pending", handle: { id: "remote-1" } };
}
export async function query() {
  return { state: "pending" };
}
export async function cancel(handle: any, host: any) {
  await host.request("${server.origin}/cancel", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(handle),
  });
}
`;
    const preview = await previewMediaDriverSource(source, {
      maxBytes: 1024 * 1024,
    });
    const versionId = "11111111-1111-4111-8111-111111111111";
    const installationId = "22222222-2222-4222-8222-222222222222";
    const version = mediaDriverVersionSchema.parse({
      id: versionId,
      installationId,
      generation: 1,
      revision: 3,
      sourceDigest: preview.sourceDigest,
      compiledDigest: preview.compiledDigest,
      sourceBytes: preview.sourceBytes,
      manifest: preview.manifest,
      methods: preview.methods,
      approvedOrigins: [server.origin],
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const saveCancellation = vi.fn(async () => {});
    const job = makeMediaDriverJob({
      provider_job_id: JSON.stringify({ handle: { id: "remote-1" } }),
      payload: {
        prompt: "cat",
        model: "m1",
        _media_driver: {
          installationId,
          driverId: "cancel-driver",
          driverVersionId: versionId,
          compiledDigest: preview.compiledDigest,
          parameters: {},
        },
        _generation_cancel: {
          state: "pending",
          attempts: 0,
        },
      },
    });

    const ctx = makeExecutorCtx(saveCancellation, async () => ({
      driverId: "cancel-driver",
      installationId,
      version,
      compiledCode: preview.compiledCode,
      connectionValues: {},
      connectionSecrets: {},
      credentialOrigins: [],
      frozenParameters: {},
      modelId: "m1",
    }));

    await executeJobCancellation(job, ctx, "lease-token");

    expect(canceledHandle).toEqual({ id: "remote-1" });
    expect(saveCancellation).toHaveBeenCalledWith(
      job.id,
      { state: "requested", attempts: 1 },
      0,
      "lease-token",
    );
  });

  it("冻结版本标识不匹配时按 provider_config_stale 拒绝调用 cancelAsync", async () => {
    const saveCancellation = vi.fn(async () => {});
    const version = mediaDriverVersionSchema.parse({
      id: "99999999-9999-4999-8999-999999999999",
      installationId: "22222222-2222-4222-8222-222222222222",
      generation: 1,
      revision: 1,
      sourceDigest: "a".repeat(64),
      compiledDigest: "b".repeat(64),
      sourceBytes: 128,
      manifest: {
        apiVersion: 1,
        id: "cancel-driver",
        version: "1.0.0",
        name: "取消测试驱动",
        origins: ["https://example.test"],
        connectionFields: [],
        models: [
          {
            id: "m1",
            name: "M1",
            capability: "image",
            execution: "async",
            parameters: [],
          },
        ],
      },
      methods: ["submit", "query", "cancel"],
      approvedOrigins: ["https://example.test"],
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    const job = makeMediaDriverJob({
      payload: {
        prompt: "cat",
        model: "m1",
        _media_driver: {
          installationId: "22222222-2222-4222-8222-222222222222",
          driverId: "cancel-driver",
          driverVersionId: "11111111-1111-4111-8111-111111111111",
          compiledDigest: "b".repeat(64),
          parameters: {},
        },
        _generation_cancel: {
          state: "pending",
          attempts: 0,
        },
      },
    });

    const ctx = makeExecutorCtx(saveCancellation, async () => ({
      driverId: "cancel-driver",
      installationId: "22222222-2222-4222-8222-222222222222",
      version,
      compiledCode: "",
      connectionValues: {},
      connectionSecrets: {},
      credentialOrigins: [],
      frozenParameters: {},
      modelId: "m1",
    }));

    await executeJobCancellation(job, ctx, "lease-token");

    expect(saveCancellation).toHaveBeenCalledWith(
      job.id,
      expect.objectContaining({
        state: "unknown",
        errorCode: "provider_config_stale",
      }),
      0,
      "lease-token",
    );
  });
});
