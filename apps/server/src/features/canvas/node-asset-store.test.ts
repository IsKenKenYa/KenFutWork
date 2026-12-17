import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCanvasService } from "./canvas-service.js";
import { CanvasFileStoreError } from "./file-store.js";
import { createCanvasNodeAssetStore } from "./node-asset-store.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("canvas node asset DEC-18 governance limits", () => {
  it("createCanvasNodeAssetStore 遵循 maxAssetBytes 限制", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "kfw-asset-gov-"));
    tempDirs.push(projectRoot);
    const store = createCanvasNodeAssetStore({
      projectRoot,
      maxAssetBytes: 1_024,
    });

    await expect(
      store.saveAsset("canvas-1", "node-1", {
        bytes: new Uint8Array(1_025),
        mimeType: "image/png",
        filename: "too-big.png",
      }),
    ).rejects.toThrow(CanvasFileStoreError);

    const ok = await store.saveAsset("canvas-1", "node-1", {
      bytes: new Uint8Array(1_024),
      mimeType: "image/png",
      filename: "ok.png",
    });
    expect(ok.sizeBytes).toBe(1_024);
  });

  it("createCanvasService.uploadNodeAsset 读取 SettingsService 的 canvasNodeAssetMaxBytes", async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), "kfw-canvas-gov-"));
    tempDirs.push(projectRoot);
    const actor = { instanceId: "inst-1", accessClientId: "client-1" };

    const service = createCanvasService({
      blob: {} as never,
      repository: {
        claimRoot: async () => projectRoot,
        findById: async () => ({
          id: "canvas-1",
          name: "c1",
          project_id: "proj-1",
          content: {
            schemaVersion: 1,
            viewport: { x: 0, y: 0, zoom: 1 },
            nodes: [],
            edges: [],
          },
        }),
      } as never,
      localInstance: {
        resolve: async () => ({
          instanceId: "inst-1",
          dataDir: projectRoot,
          createdAt: new Date().toISOString(),
        }),
      } as never,
      projects: {
        getProject: async () => ({
          id: "proj-1",
          instance_id: "inst-1",
          name: "P1",
          work_dir: projectRoot,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      } as never,
      projectFiles: {} as never,
      settings: {
        getInstanceSettings: async () =>
          ({ canvasNodeAssetMaxBytes: 1_024 }) as never,
      },
    });

    await expect(
      service.uploadNodeAsset?.(actor, "canvas-1", "node-1", {
        mimeType: "image/png",
        filename: "big.png",
        contentBase64: Buffer.alloc(1_025, 1).toString("base64"),
      }),
    ).rejects.toThrow(/1024 B/);
  });
});
