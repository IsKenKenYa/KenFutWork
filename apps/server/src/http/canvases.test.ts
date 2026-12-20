import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canvasContentSchema } from "@kenfutwork/shared";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import {
  type CanvasService,
  CanvasServiceError,
  createCanvasService,
} from "../features/canvas/canvas-service.js";
import { CanvasFileStoreError } from "../features/canvas/file-store.js";
import { ProjectFileError } from "../features/project-files/types.js";
import { registerCanvasRoutes } from "./canvases.js";

const actor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "client",
};
const revision = "a".repeat(64);
const nextRevision = "b".repeat(64);
const content = canvasContentSchema.parse({
  schemaVersion: 1,
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [{ id: "shape", type: "text", position: { x: 0, y: 0 }, data: {} }],
  edges: [],
});

async function fixture(
  options: {
    authenticated?: boolean;
    saveError?: Error;
    readError?: Error;
    omitSyncFolder?: boolean;
  } = {},
) {
  const save = vi.fn<CanvasService["saveCanvasContent"]>(async () => {
    if (options.saveError) throw options.saveError;
    return {
      revision: nextRevision,
      fileReferences: { image: "oss://project-assets/image.png" },
    };
  });
  const service: CanvasService = {
    listCanvases: async () => [],
    ...(options.omitSyncFolder
      ? {}
      : {
          syncFolderCanvases: async (_actor, projectId) => ({
            syncedCount: 1,
            discoveredIds: ["33333333-3333-4333-8333-333333333332"],
            canvases: [
              {
                id: "33333333-3333-4333-8333-333333333332",
                name: "新发现画布",
                isPrimary: false,
                fileMissing: false,
              },
            ],
            projectRoot: `/workspace/${projectId}`,
            storageDriver: "local-folder" as const,
          }),
        }),
    createCanvas: async () => {
      throw new Error("unused");
    },
    renameCanvas: async () => {
      throw new Error("unused");
    },
    deleteCanvas: async () => {},
    readCanvasContent: async () => content,
    getCanvas: async () => {
      if (options.readError) throw options.readError;
      return {
        id: "canvas",
        projectId: "project",
        name: "画布",
        content,
        revision,
      };
    },
    saveCanvasContent: save,
    insertImageElement: async () => ({ elementId: "image" }),
    insertVideoElement: async () => ({ elementId: "video" }),
    listNodeAssets: async (_actor, canvasId, nodeId) => [
      {
        assetName: "mask.png",
        nodeId,
        mimeType: "image/png",
        sizeBytes: 4,
        createdAt: "2026-01-01T00:00:00.000Z",
        url: `/api/canvases/${canvasId}/nodes/${nodeId}/assets/mask.png`,
      },
    ],
    uploadNodeAsset: async (_actor, canvasId, nodeId, input) => ({
      assetName: input.filename ?? "asset.png",
      nodeId,
      mimeType: input.mimeType,
      sizeBytes: Buffer.from(input.contentBase64, "base64").byteLength,
      createdAt: "2026-01-01T00:00:00.000Z",
      url: `/api/canvases/${canvasId}/nodes/${nodeId}/assets/${input.filename ?? "asset.png"}`,
    }),
    readNodeAsset: async (_actor, _canvasId, _nodeId, assetName) => {
      if (assetName === "mask.png") {
        return {
          assetName,
          mimeType: "image/png",
          sizeBytes: 4,
          bytes: Buffer.from([137, 80, 78, 71]),
        };
      }
      if (assetName === "evil.html") {
        return {
          assetName,
          mimeType: "text/html; charset=utf-8",
          sizeBytes: 13,
          bytes: Buffer.from("<script>1</script>"),
        };
      }
      if (assetName === "icon.svg") {
        return {
          assetName,
          mimeType: "image/svg+xml",
          sizeBytes: 12,
          bytes: Buffer.from("<svg></svg>"),
        };
      }
      return null;
    },
    deleteNodeAsset: async (_actor, _canvasId, _nodeId, assetName) =>
      assetName === "mask.png",
  };
  const app = Fastify();
  await registerCanvasRoutes(app, {
    canvasService: service,
    localAccess: {
      authenticate: async () =>
        options.authenticated === false ? null : actor,
    },
  });
  return { app, save };
}

describe("画布文件版本的HTTP边界", () => {
  it("素材缺失和素材冲突保留恢复指引与拒绝状态", async () => {
    const missing = await fixture({
      readError: new ProjectFileError(
        "file_missing",
        "素材缺失，请重新关联文件。",
      ),
    });
    const conflict = await fixture({
      saveError: new ProjectFileError(
        "file_conflict",
        "素材已在外部修改，请重新加载。",
      ),
    });
    try {
      const read = await missing.app.inject({
        method: "GET",
        url: "/api/canvases/canvas",
      });
      expect(read.statusCode).toBe(409);
      expect(read.json()).toEqual({
        error: {
          code: "canvas_file_missing",
          message: "素材缺失，请重新关联文件。",
        },
      });
      const write = await conflict.app.inject({
        method: "PUT",
        url: "/api/canvases/canvas",
        payload: { content, expectedRevision: revision },
      });
      expect(write.statusCode).toBe(409);
      expect(write.json()).toEqual({
        error: {
          code: "canvas_revision_conflict",
          message: "素材已在外部修改，请重新加载。",
        },
      });
    } finally {
      await missing.app.close();
      await conflict.app.close();
    }
  });
  it("读取返回权威文件版本，保存将期望版本传入服务并返回引用回执", async () => {
    const { app, save } = await fixture();
    try {
      const read = await app.inject({
        method: "GET",
        url: "/api/canvases/canvas",
      });
      expect(read.statusCode).toBe(200);
      expect(read.json().canvas.revision).toBe(revision);
      const result = await app.inject({
        method: "PUT",
        url: "/api/canvases/canvas",
        payload: { content, expectedRevision: revision },
      });
      expect(result.statusCode).toBe(200);
      expect(save).toHaveBeenCalledExactlyOnceWith(
        actor,
        "canvas",
        content,
        revision,
      );
      expect(result.json()).toEqual({
        ok: true,
        revision: nextRevision,
        fileReferences: { image: "oss://project-assets/image.png" },
      });
    } finally {
      await app.close();
    }
  });

  it.each([undefined, "old", 42])(
    "缺失或非法版本 %s 不能进入写入服务",
    async (expectedRevision) => {
      const { app, save } = await fixture();
      try {
        const result = await app.inject({
          method: "PUT",
          url: "/api/canvases/canvas",
          payload: { content, expectedRevision },
        });
        expect(result.statusCode).toBe(400);
        expect(save).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    },
  );

  it("文件冲突保留409与可读错误，而非被错误契约转换成500", async () => {
    const { app } = await fixture({
      saveError: new CanvasFileStoreError(
        "revision_conflict",
        "画布已改变，请重新加载。",
      ),
    });
    try {
      const result = await app.inject({
        method: "PUT",
        url: "/api/canvases/canvas",
        payload: { content, expectedRevision: revision },
      });
      expect(result.statusCode).toBe(409);
      expect(result.json()).toEqual({
        error: {
          code: "canvas_revision_conflict",
          message: "画布已改变，请重新加载。",
        },
      });
    } finally {
      await app.close();
    }
  });

  it("已索引文件缺失保持明确失败，未获授权的保存不调用服务", async () => {
    const missing = await fixture({
      readError: new CanvasServiceError(
        "canvas_file_missing",
        "画布文件缺失，请恢复项目文件。",
        409,
      ),
    });
    const denied = await fixture({ authenticated: false });
    try {
      const read = await missing.app.inject({
        method: "GET",
        url: "/api/canvases/canvas",
      });
      expect(read.statusCode).toBe(409);
      expect(read.json().error.code).toBe("canvas_file_missing");
      const write = await denied.app.inject({
        method: "PUT",
        url: "/api/canvases/canvas",
        payload: { content, expectedRevision: revision },
      });
      expect(write.statusCode).toBe(401);
      expect(denied.save).not.toHaveBeenCalled();
    } finally {
      await missing.app.close();
      await denied.app.close();
    }
  });

  it("节点资产路由支持列出、上传与读取并在缺失时返回404", async () => {
    const { app } = await fixture();
    try {
      const listed = await app.inject({
        method: "GET",
        url: "/api/canvases/canvas/nodes/n1/assets",
      });
      expect(listed.statusCode).toBe(200);
      expect(listed.json().assets).toHaveLength(1);

      const uploaded = await app.inject({
        method: "POST",
        url: "/api/canvases/canvas/nodes/n1/assets",
        payload: {
          mimeType: "image/png",
          filename: "mask.png",
          contentBase64: Buffer.from([137, 80, 78, 71]).toString("base64"),
        },
      });
      expect(uploaded.statusCode).toBe(201);
      expect(uploaded.json().asset.assetName).toBe("mask.png");

      const fetched = await app.inject({
        method: "GET",
        url: "/api/canvases/canvas/nodes/n1/assets/mask.png",
      });
      expect(fetched.statusCode).toBe(200);
      expect(fetched.headers["content-type"]).toContain("image/png");
      expect(fetched.headers["x-content-type-options"]).toBe("nosniff");
      expect(fetched.headers["content-disposition"]).toBeUndefined();

      for (const dangerousName of ["evil.html", "icon.svg"]) {
        const res = await app.inject({
          method: "GET",
          url: `/api/canvases/canvas/nodes/n1/assets/${dangerousName}`,
        });
        expect(res.statusCode).toBe(200);
        expect(res.headers["x-content-type-options"]).toBe("nosniff");
        expect(res.headers["content-disposition"]).toBe(
          `attachment; filename="${dangerousName}"`,
        );
        expect(res.headers["content-security-policy"]).toBe("sandbox");
      }

      const deleted = await app.inject({
        method: "DELETE",
        url: "/api/canvases/canvas/nodes/n1/assets/mask.png",
      });
      expect(deleted.statusCode).toBe(200);
      expect(deleted.json()).toEqual({ ok: true, assetName: "mask.png" });

      const deleteMissing = await app.inject({
        method: "DELETE",
        url: "/api/canvases/canvas/nodes/n1/assets/missing.png",
      });
      expect(deleteMissing.statusCode).toBe(404);

      const missing = await app.inject({
        method: "GET",
        url: "/api/canvases/canvas/nodes/n1/assets/missing.png",
      });
      expect(missing.statusCode).toBe(404);
    } finally {
      await app.close();
    }
  });

  it("节点资产上传路由 bodyLimit 允许超过 28 MiB 的高配治理请求进入实例字节校验", async () => {
    const projectRoot = await mkdtemp(
      join(tmpdir(), "kfw-canvas-route-limit-"),
    );
    let configuredLimit = 32 * 1024 * 1024;
    const realService = createCanvasService({
      blob: {} as never,
      repository: {
        claimRoot: async () => projectRoot,
        findById: async () => ({
          id: "canvas",
          name: "c1",
          project_id: "project",
          content,
        }),
      } as never,
      localInstance: {
        resolve: async () => ({
          instanceId: actor.instanceId,
          dataDir: projectRoot,
          createdAt: new Date().toISOString(),
        }),
      } as never,
      projects: {
        getProject: async () => ({
          id: "project",
          instance_id: actor.instanceId,
          name: "P1",
          work_dir: projectRoot,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      } as never,
      projectFiles: {} as never,
      settings: {
        getInstanceSettings: async () =>
          ({ canvasNodeAssetMaxBytes: configuredLimit }) as never,
      },
    });
    const app = Fastify();
    await registerCanvasRoutes(app, {
      localAccess: { authenticate: async () => actor },
      canvasService: realService,
    });
    try {
      const payload29MiB = Buffer.alloc(29 * 1024 * 1024, 1).toString("base64");
      const allowed = await app.inject({
        method: "POST",
        url: "/api/canvases/canvas/nodes/n1/assets",
        payload: {
          mimeType: "video/mp4",
          filename: "clip.mp4",
          contentBase64: payload29MiB,
        },
      });
      expect(allowed.statusCode).toBe(201);

      configuredLimit = 20 * 1024 * 1024;
      const rejectedByInstance = await app.inject({
        method: "POST",
        url: "/api/canvases/canvas/nodes/n1/assets",
        payload: {
          mimeType: "video/mp4",
          filename: "clip.mp4",
          contentBase64: payload29MiB,
        },
      });
      expect(rejectedByInstance.statusCode).toBe(400);
      expect(rejectedByInstance.json().error.message).toContain("20 MiB");
    } finally {
      await app.close();
      await rm(projectRoot, { recursive: true, force: true });
    }
  });

  it("POST /api/projects/:projectId/canvases/sync-folder 鉴权并返回同步结果", async () => {
    const authed = await fixture();
    const denied = await fixture({ authenticated: false });
    const disabled = await fixture({ omitSyncFolder: true });
    try {
      const ok = await authed.app.inject({
        method: "POST",
        url: "/api/projects/p1/canvases/sync-folder",
      });
      expect(ok.statusCode).toBe(200);
      expect(ok.json()).toMatchObject({
        syncedCount: 1,
        discoveredIds: ["33333333-3333-4333-8333-333333333332"],
        storageDriver: "local-folder",
      });

      const unauth = await denied.app.inject({
        method: "POST",
        url: "/api/projects/p1/canvases/sync-folder",
      });
      expect(unauth.statusCode).toBe(401);

      const unavail = await disabled.app.inject({
        method: "POST",
        url: "/api/projects/p1/canvases/sync-folder",
      });
      expect(unavail.statusCode).toBe(503);
    } finally {
      await authed.app.close();
      await denied.app.close();
      await disabled.app.close();
    }
  });
});
