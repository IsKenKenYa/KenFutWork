import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { registerBlobRoutes } from "../../http/blobs.js";
import {
  createLocalFsBlobStore,
  quantizeSignedExpiry,
} from "../blob/providers/local-fs.js";
import { createLocalInstanceService } from "../local-instance/service.js";
import { createCanvasService } from "./canvas-service.js";
import type { CanvasRepository, CanvasRow } from "./repository.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("创作画布无锁快速读取、并发素材解析与缓存边界", () => {
  it("已登记的规范画布读取不加顾问锁、不进 claimRoot 写事务，且并发解析去重素材", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "canvas-fast-read-")),
    );
    roots.push(root);
    const actor = { instanceId: "instance-fast", accessClientId: "client-1" };
    const rows = new Map<string, CanvasRow>();
    const withDocumentLock = vi.fn(
      async (
        _instance: string,
        _id: string,
        operation: (signal: AbortSignal) => Promise<unknown>,
      ) => operation(new AbortController().signal),
    );
    const claimRoot = vi.fn(async () => root);
    const repository: CanvasRepository = {
      notificationTarget: async () => null,
      notifyChanged: vi.fn(async () => {}),
      withDocumentLock:
        withDocumentLock as CanvasRepository["withDocumentLock"],
      list: async () => [],
      create: async (input) => {
        const row: CanvasRow = {
          id: input.canvasId,
          project_id: input.projectId,
          name: input.name,
          root_directory: root,
          is_primary: true,
          content: {
            schemaVersion: 1,
            viewport: { x: 0, y: 0, zoom: 1 },
            nodes: [],
            edges: [],
          },
        };
        rows.set(row.id, row);
        return row;
      },
      rename: async () => 1,
      remove: async () => 1,
      claimRoot,
      findById: async (_instance, id) => {
        const row = rows.get(id);
        return row ? structuredClone(row) : null;
      },
      findProjectBrandKitId: async () => null,
      recordFileIndex: async (_instance, id) => {
        const row = rows.get(id);
        if (!row) return 0;
        row.content = { storage: "project-files" };
        return 1;
      },
    };

    const assetA = randomUUID();
    const assetB = randomUUID();
    const versionA = createHash("sha256").update("a").digest("hex");
    const versionB = createHash("sha256").update("b").digest("hex");
    let inFlight = 0;
    let maxConcurrency = 0;
    const describedIds: string[] = [];

    const service = createCanvasService({
      repository,
      localInstance: createLocalInstanceService({
        repository: { ensure: async () => actor.instanceId },
        dataDir: root,
      }),
      projects: {
        getProject: async () => ({
          id: "project-1",
          enabled_modes: ["code", "design"],
          work_dir: root,
        }),
      } as never,
      blob: {
        bucket: () => ({
          resolveUrl: async (objectPath: string) =>
            `http://127.0.0.1:3001/api/blobs/project-assets/${objectPath}`,
        }),
      } as never,
      projectFiles: {
        describe: async (_actor: unknown, assetId: string) => {
          describedIds.push(assetId);
          inFlight += 1;
          maxConcurrency = Math.max(maxConcurrency, inFlight);
          await new Promise((r) => setTimeout(r, 15));
          inFlight -= 1;
          return {
            assetId,
            bucket: "project-assets",
            objectPath: `${actor.instanceId}/project-files/${assetId}`,
            relativePath: assetId === assetA ? "a.png" : "b.png",
            version: assetId === assetA ? versionA : versionB,
          };
        },
      } as never,
    });

    const created = await service.createCanvas(actor, "project-1", {
      name: "规范画布",
    });
    const marker = (id: string) =>
      `oss://project-assets/${actor.instanceId}/project-files/${id}`;
    const saved = await service.saveCanvasContent(
      actor,
      created.id,
      {
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          {
            id: "el-1",
            type: "image",
            position: { x: 0, y: 0 },
            data: {
              outputs: {
                f1: {
                  id: "f1",
                  kind: "image",
                  assetId: assetA,
                  url: marker(assetA),
                  metadata: {
                    assetId: assetA,
                    relativePath: "a.png",
                    version: versionA,
                    storageRef: marker(assetA),
                  },
                },
                f2: {
                  id: "f2",
                  kind: "image",
                  assetId: assetB,
                  url: marker(assetB),
                  metadata: {
                    assetId: assetB,
                    relativePath: "b.png",
                    version: versionB,
                    storageRef: marker(assetB),
                  },
                },
                // 重复引用同一素材，验证单次读取内去重
                f3: {
                  id: "f3",
                  kind: "image",
                  assetId: assetA,
                  url: marker(assetA),
                  metadata: {
                    assetId: assetA,
                    relativePath: "a.png",
                    version: versionA,
                    storageRef: marker(assetA),
                  },
                },
              },
            },
          },
        ],
        edges: [],
      },
      created.revision,
    );

    withDocumentLock.mockClear();
    claimRoot.mockClear();
    describedIds.length = 0;
    inFlight = 0;
    maxConcurrency = 0;

    const loaded = await service.getCanvas(actor, created.id);
    expect(loaded.revision).toBe(saved.revision);
    expect(withDocumentLock).not.toHaveBeenCalled();
    expect(claimRoot).not.toHaveBeenCalled();
    expect(maxConcurrency).toBe(2);
    expect(describedIds).toHaveLength(2);
    const outputs = loaded.content.nodes[0]?.data.outputs;
    expect(outputs?.f1?.url).toContain(assetA);
    expect(outputs?.f2?.url).toContain(assetB);
    expect(outputs?.f3?.url).toContain(assetA);

    // 轻量修订号读取同样无锁且精确反映最新保存版本
    expect(await service.readCanvasRevision?.(actor, created.id)).toBe(
      saved.revision,
    );
    expect(withDocumentLock).not.toHaveBeenCalled();

    // 外部同长度覆盖磁盘文件后，SHA-256 校验立即感知新内容而非返回旧缓存
    const canvasPath = join(
      root,
      ".kenfutwork",
      "canvases",
      `${created.id}.json`,
    );
    await writeFile(
      canvasPath,
      JSON.stringify({
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: "ext-1", type: "text", position: { x: 0, y: 0 }, data: {} },
        ],
        edges: [],
      }),
    );
    const firstExternal = await service.readCanvasContent(actor, created.id);
    expect(firstExternal.nodes[0]?.id).toBe("ext-1");
    await writeFile(
      canvasPath,
      JSON.stringify({
        schemaVersion: 1,
        viewport: { x: 0, y: 0, zoom: 1 },
        nodes: [
          { id: "ext-2", type: "text", position: { x: 0, y: 0 }, data: {} },
        ],
        edges: [],
      }),
    );
    const secondExternal = await service.readCanvasContent(actor, created.id);
    expect(secondExternal.nodes[0]?.id).toBe("ext-2");
  });

  it("签名链接按时间桶量化保持缓存稳定，且本地 blob 路由支持 Cache-Control 与 304 协商", async () => {
    // 同一 30 分钟桶内的两次签名得到完全一致的过期时间戳，且剩余有效期不短于请求时长
    const t1 = 1_700_000_100;
    const t2 = 1_700_000_500;
    const exp1 = quantizeSignedExpiry(t1, 3600);
    const exp2 = quantizeSignedExpiry(t2, 3600);
    expect(exp1).toBe(exp2);
    expect(exp1 - t1).toBeGreaterThanOrEqual(3600);
    expect(exp2 - t2).toBeGreaterThanOrEqual(3600);
    // 短有效期不做桶量化
    expect(quantizeSignedExpiry(t1, 60)).toBe(t1 + 60);

    const root = await mkdtemp(join(tmpdir(), "blob-cache-"));
    roots.push(root);
    const signingSecret = "test-blob-secret";
    const store = createLocalFsBlobStore({
      publicBaseUrl: "http://127.0.0.1:3001/api/blobs/",
      rootDir: root,
      signingSecret,
    });
    const bucket = store.bucket("user-avatars");
    await bucket.upload("u1/avatar.png", new Uint8Array([137, 80, 78, 71]), {
      contentType: "image/png",
      upsert: true,
    });
    const signedUrl = await bucket.createSignedUrl("u1/avatar.png", 3600);
    const parsed = new URL(signedUrl);

    const app = Fastify();
    await registerBlobRoutes(app, {
      rootDir: root,
      signingSecret,
      blob: store,
    });
    try {
      const first = await app.inject({
        method: "GET",
        url: `${parsed.pathname}${parsed.search}`,
      });
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toBe("private, max-age=3600");
      expect(first.headers.etag).toBeTruthy();

      const second = await app.inject({
        method: "GET",
        url: `${parsed.pathname}${parsed.search}`,
        headers: { "if-none-match": String(first.headers.etag) },
      });
      expect(second.statusCode).toBe(304);
      expect(second.rawPayload.byteLength).toBe(0);
    } finally {
      await app.close();
    }
  });
});
