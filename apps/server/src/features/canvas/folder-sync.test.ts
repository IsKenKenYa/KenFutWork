import { createHash } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CanvasContent } from "@kenfutwork/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createCanvasService } from "./canvas-service.js";
import {
  listCanvasFiles,
  localFolderCanvasStorageDriver,
} from "./file-store.js";
import type { CanvasRepository, CanvasRow } from "./repository.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

const actor = {
  instanceId: "11111111-1111-4111-8111-111111111111",
  accessClientId: "local-client",
};
const projectId = "22222222-2222-4222-8222-222222222222";
const uuidA = "33333333-3333-4333-8333-333333333331";
const uuidB = "33333333-3333-4333-8333-333333333332";
const uuidDeleted = "33333333-3333-4333-8333-333333333333";
const uuidUpper = "33333333-3333-4333-8333-33333333abcd".toUpperCase();
const uuidMismatch = "33333333-3333-4333-8333-333333333335";

function doc(title?: string): CanvasContent {
  return {
    schemaVersion: 1,
    ...(title !== undefined ? { title } : {}),
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
}

describe("listCanvasFiles", () => {
  it("目录不存在时返回空数组而不报错", async () => {
    const missingRoot = join(tmpdir(), `kfw-nonexistent-${Date.now()}`);
    expect(await listCanvasFiles(missingRoot)).toEqual([]);

    const emptyProject = await makeTempDir("kfw-empty-project-");
    expect(await listCanvasFiles(emptyProject)).toEqual([]);
  });

  it("扫描多个有效画布并跳过符号链接、非常规文件、非法文件名和损坏 JSON", async () => {
    const root = await makeTempDir("kfw-scan-");
    const outside = await makeTempDir("kfw-outside-");
    const canvasesDir = join(root, ".kenfutwork", "canvases");
    await mkdir(canvasesDir, { recursive: true });

    const validA = JSON.stringify(doc("海报草稿"));
    const validB = JSON.stringify(doc());
    await writeFile(join(canvasesDir, `${uuidA}.json`), validA);
    await writeFile(join(canvasesDir, "sketch-01.json"), validB);
    await writeFile(
      join(canvasesDir, `${uuidB}.json`),
      JSON.stringify({ ...doc("复制改名"), id: uuidA }),
    );
    await writeFile(join(canvasesDir, "broken.json"), "{not-json");
    await writeFile(
      join(canvasesDir, "wrong-schema.json"),
      JSON.stringify({ schemaVersion: 99, nodes: [] }),
    );
    await writeFile(join(canvasesDir, "bad name.json"), validB);
    await writeFile(join(canvasesDir, ".tmp.json"), validB);
    await mkdir(join(canvasesDir, "subdir.json"));

    const secretFile = join(outside, "secret.json");
    await writeFile(secretFile, JSON.stringify(doc("外部文件")));
    await symlink(secretFile, join(canvasesDir, "linked.json"));

    const found = await listCanvasFiles(root);
    const byId = new Map(found.map((entry) => [entry.canvasId, entry]));

    expect(byId.size).toBe(2);
    expect(byId.get(uuidA)).toMatchObject({
      canvasId: uuidA,
      title: "海报草稿",
      revision: createHash("sha256")
        .update(await readFile(join(canvasesDir, `${uuidA}.json`)))
        .digest("hex"),
    });
    expect(byId.get("sketch-01")).toMatchObject({
      canvasId: "sketch-01",
      title: "sketch-01",
      revision: createHash("sha256")
        .update(await readFile(join(canvasesDir, "sketch-01.json")))
        .digest("hex"),
    });
    const entryA = byId.get(uuidA);
    expect(entryA ? Number.isNaN(Date.parse(entryA.updatedAt)) : true).toBe(
      false,
    );
    expect(localFolderCanvasStorageDriver.kind).toBe("local-folder");
  });

  it("拒绝符号链接形式的 .kenfutwork/canvases 目录", async () => {
    const root = await makeTempDir("kfw-symlink-dir-");
    const outside = await makeTempDir("kfw-outside-dir-");
    await mkdir(join(root, ".kenfutwork"), { recursive: true });
    await symlink(outside, join(root, ".kenfutwork", "canvases"));

    await expect(listCanvasFiles(root)).rejects.toMatchObject({
      code: "invalid_path",
    });
  });
});

describe("syncFolderCanvases", () => {
  it("幂等同步本地目录中的有效 UUID 画布，跳过已登记与软删除项", async () => {
    const root = await makeTempDir("kfw-sync-");
    const canvasesDir = join(root, ".kenfutwork", "canvases");
    await mkdir(canvasesDir, { recursive: true });
    await writeFile(
      join(canvasesDir, `${uuidA}.json`),
      JSON.stringify(doc("A")),
    );
    await writeFile(
      join(canvasesDir, `${uuidB}.json`),
      JSON.stringify(doc("B")),
    );
    await writeFile(
      join(canvasesDir, `${uuidDeleted}.json`),
      JSON.stringify(doc("已删")),
    );
    await writeFile(
      join(canvasesDir, "non-uuid-note.json"),
      JSON.stringify(doc("非UUID")),
    );
    await writeFile(
      join(canvasesDir, `${uuidUpper}.json`),
      JSON.stringify(doc("大写UUID")),
    );
    await writeFile(
      join(canvasesDir, `${uuidMismatch}.json`),
      JSON.stringify({ ...doc("内部ID不一致"), id: uuidA }),
    );

    const rows = new Map<string, CanvasRow>([
      [
        uuidA,
        {
          id: uuidA,
          name: "已有A",
          project_id: projectId,
          content: {
            storage: "project-files",
            path: `.kenfutwork/canvases/${uuidA}.json`,
          },
          root_directory: root,
          is_primary: true,
        },
      ],
    ]);
    const deletedIds = new Set([uuidDeleted]);
    const registeredRoots: string[] = [];

    const repository: CanvasRepository = {
      notificationTarget: async () => null,
      notifyChanged: async () => {},
      withDocumentLock: async (_i, _c, op) => op(new AbortController().signal),
      list: async () => [...rows.values()],
      create: async () => null,
      registerDiscoveredFile: async (input) => {
        if (rows.has(input.canvasId) || deletedIds.has(input.canvasId)) {
          return null;
        }
        registeredRoots.push(input.rootDirectory);
        const created: CanvasRow = {
          id: input.canvasId,
          name: input.name,
          project_id: input.projectId,
          content: {
            storage: "project-files",
            path: `.kenfutwork/canvases/${input.canvasId}.json`,
          },
          root_directory: input.rootDirectory,
          is_primary: false,
        };
        rows.set(created.id, created);
        return created;
      },
      rename: async () => 0,
      remove: async () => 0,
      claimRoot: async () => root,
      findById: async (_i, id) => rows.get(id) ?? null,
      findProjectBrandKitId: async () => null,
      recordFileIndex: async () => 0,
    };

    const service = createCanvasService({
      blob: {} as never,
      repository,
      localInstance: {
        resolve: async () => ({
          instanceId: actor.instanceId,
          dataDir: root,
          createdAt: new Date().toISOString(),
        }),
      } as never,
      projects: {
        getProject: async () => ({
          id: projectId,
          instance_id: actor.instanceId,
          name: "本地项目",
          work_dir: root,
          enabled_modes: ["design"],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      } as never,
      projectFiles: {} as never,
    });

    if (!service.syncFolderCanvases) {
      throw new Error("syncFolderCanvases should be defined");
    }
    const first = await service.syncFolderCanvases(actor, projectId);
    expect(first.syncedCount).toBe(1);
    expect(first.discoveredIds).toEqual([uuidB]);
    expect(first.storageDriver).toBe("local-folder");
    expect(first.projectRoot).toBeTruthy();
    expect(first.canvases.map((c) => c.id).sort()).toEqual(
      [uuidA, uuidB].sort(),
    );
    expect(registeredRoots).toHaveLength(1);

    const second = await service.syncFolderCanvases(actor, projectId);
    expect(second.syncedCount).toBe(0);
    expect(second.discoveredIds).toEqual([]);
    expect(second.canvases).toHaveLength(2);
  });

  it("未启用 design/flow 的项目拒绝扫描同步", async () => {
    const root = await makeTempDir("kfw-sync-code-only-");
    const service = createCanvasService({
      blob: {} as never,
      repository: {
        registerDiscoveredFile: async () => null,
      } as never,
      localInstance: {
        resolve: async () => ({
          instanceId: actor.instanceId,
          dataDir: root,
          createdAt: new Date().toISOString(),
        }),
      } as never,
      projects: {
        getProject: async () => ({
          id: projectId,
          instance_id: actor.instanceId,
          name: "纯Code项目",
          work_dir: root,
          enabled_modes: ["code"],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      } as never,
      projectFiles: {} as never,
    });

    if (!service.syncFolderCanvases) {
      throw new Error("syncFolderCanvases should be defined");
    }
    await expect(
      service.syncFolderCanvases(actor, projectId),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
