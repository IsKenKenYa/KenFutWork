import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { migrateCanvas } from "../../../scripts/旧画布转换.js";
import { createLocalFsBlobStore } from "../blob/providers/local-fs.js";
import { createCodeUiHttpFixture } from "../code-ui/code-ui-http.fixture.js";
import type { ExecutionScopes } from "../execution/scope-service.js";
import { createLocalInstanceRepository } from "../local-instance/repository.js";
import { createProjectFileRepository } from "../project-files/repository.js";
import { createProjectFileService } from "../project-files/service.js";
import type { ProjectFileService } from "../project-files/types.js";
import { createProjectRepository } from "../projects/repository.js";
import { createTaskWorkDatabase } from "../task-work/test-postgres-schema.js";
import { createCanvasService } from "./canvas-service.js";
import { createCanvasFileStore } from "./file-store.js";
import { createCanvasRepository } from "./repository.js";

describe.skipIf(process.env.KENFUTWORK_CRUD_TEST_PG !== "1")(
  "实例画布真实 Postgres",
  () => {
    it("历史素材损坏时仍可打开、改名、移动及删除，改动历史引用仍检查权限", async () => {
      const fixture = await createCodeUiHttpFixture();
      try {
        const projectRoot = join(fixture.directory, "canvas-history");
        await mkdir(projectRoot);
        const { project } = await createProjectRepository(
          fixture.database.persistence,
        ).createProject({
          instanceId: fixture.actor.instanceId,
          createdByClientId: fixture.actor.accessClientId,
          name: "历史素材",
          slug: `canvas-${randomUUID()}`,
          description: null,
          kind: "design",
          canvasName: "主画布",
          workDir: projectRoot,
        });
        const created = await fixture.client.request(
          `/api/projects/${project.id}/canvases`,
          { name: "初稿" },
        );
        expect(created.status).toBe(201);
        const canvas = created.body.canvas;
        const path = `/api/canvases/${canvas.id}`;
        const store = createCanvasFileStore({ projectRoot });
        const fileRef = (assetId: string) =>
          `oss://project-assets/${fixture.actor.instanceId}/project-files/${assetId}`;
        const missing = randomUUID();
        const original = await store.save(
          canvas.id,
          {
            ...canvas.content,
            nodes: [
              {
                id: "image",
                type: "image",
                position: { x: 0, y: 0 },
                data: {
                  history: [
                    {
                      id: "previous",
                      createdAt: new Date().toISOString(),
                      outputs: {
                        image: {
                          id: "image",
                          kind: "image",
                          url: "oss://project-assets/missing.png",
                        },
                        projectFile: {
                          id: "projectFile",
                          kind: "image",
                          url: fileRef(randomUUID()),
                        },
                        inline: {
                          id: "inline",
                          kind: "image",
                          url: "data:image/png;base64,!",
                        },
                        indexed: {
                          id: "indexed",
                          kind: "image",
                          assetId: missing,
                          url: fileRef(missing),
                          metadata: {
                            assetId: missing,
                            storageRef: fileRef(missing),
                            relativePath: "missing.png",
                            version: "a".repeat(64),
                          },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
          canvas.revision,
        );
        const opened = await fixture.client.request(path);
        expect(opened.status).toBe(200);
        expect(opened.body.canvas.revision).toBe(original.revision);
        const renamed = await fixture.client.request(
          path,
          {
            expectedName: "初稿",
            expectedRevision: original.revision,
            name: "终稿",
          },
          "PATCH",
        );
        expect(renamed.body.canvas.name).toBe("终稿");
        expect((await store.read(canvas.id))?.revision).toBe(original.revision);
        const content = renamed.body.canvas.content;
        const history = content.nodes[0].data.history[0].outputs;
        expect(history.projectFile.url).toContain("/api/blobs/");
        expect(history.indexed.url).toBeUndefined();
        content.nodes[0].position.x = 42;
        const saved = await fixture.client.request(
          path,
          { content, expectedRevision: original.revision },
          "PUT",
        );
        expect(saved.status).toBe(200);
        const node = (await store.read(canvas.id))?.content.nodes[0];
        expect(node?.position.x).toBe(42);
        expect(node?.data.history).toEqual(
          original.content.nodes[0]?.data.history,
        );
        history.projectFile = {
          id: "projectFile",
          kind: "image",
          url: fileRef(randomUUID()),
        };
        const denied = await fixture.client.request(
          path,
          { content, expectedRevision: saved.body.revision },
          "PUT",
        );
        expect(denied.status).toBe(404);
        expect((await store.read(canvas.id))?.revision).toBe(
          saved.body.revision,
        );
        const stale = await fixture.client.request(
          path,
          { expectedRevision: original.revision },
          "DELETE",
        );
        expect(stale.status).toBe(409);
        const removed = await fixture.client.request(
          path,
          { expectedRevision: saved.body.revision },
          "DELETE",
        );
        expect(removed.status).toBe(200);
        expect((await fixture.client.request(path)).status).toBe(404);
      } finally {
        await fixture.close();
      }
    });
    it("独立迁移当前与历史素材，重复执行保留文件和版本，拒绝跨实例访问", async () => {
      const database = await createTaskWorkDatabase();
      try {
        const instanceId = await createLocalInstanceRepository(
          database.persistence,
        ).ensure();
        const projectRoot = join(database.directory, "canvas-project");
        await mkdir(projectRoot);
        const { project } = await createProjectRepository(
          database.persistence,
        ).createProject({
          instanceId,
          createdByClientId: null,
          name: "画布",
          slug: `canvas-${randomUUID()}`,
          description: null,
          kind: "design",
          canvasName: "主画布",
          workDir: projectRoot,
        });
        const repository = createCanvasRepository(database.persistence);
        const actor = { instanceId, accessClientId: null };
        const projects = createProjectRepository(database.persistence);
        const blob = createLocalFsBlobStore({
          rootDir: join(database.directory, "canvas-blob"),
          publicBaseUrl: "http://localhost/api/blobs",
          signingSecret: "canvas-blob-test-secret",
        });
        const projectFileRepository = createProjectFileRepository(
          database.persistence,
        );
        const projectFiles: ProjectFileService = createProjectFileService({
          repository: projectFileRepository,
          canvases: repository,
          localInstance: database.localInstance,
          projects: {
            getProject: async (current, id) => {
              const project = await projects.findActiveById(
                current.instanceId,
                id,
              );
              if (!project) throw new Error("项目不存在");
              return project;
            },
          },
          executionScopes: {
            openTask: async () => {
              throw new Error("Canvas project assets do not use Code Tasks");
            },
          } as Pick<ExecutionScopes, "openTask">,
        });
        blob.registerNamespace({
          bucket: "project-assets",
          namespace: "project-files",
          provider: projectFiles.namespaceProvider,
          publicRead: false,
        });
        const legacyBucket = blob.bucket("project-assets");
        const sourceBytes = new Map([
          ["first.png", Buffer.from("first-image")],
          ["second.png", Buffer.from("second-image")],
        ]);
        for (const [objectPath, bytes] of sourceBytes) {
          await blob.bucket("project-assets").upload(objectPath, bytes, {
            contentType: "image/png",
          });
        }
        const service = createCanvasService({
          repository,
          localInstance: database.localInstance,
          projects: {
            getProject: async (_actor, id) => {
              const project = await projects.findActiveById(instanceId, id);
              if (!project) throw new Error("项目不存在");
              return project;
            },
          },
          blob,
          projectFiles,
        });
        const canvas = await service.createCanvas(actor, project.id, {
          name: "主画布",
        });
        const initial = await service.getCanvas(actor, canvas.id);
        expect(initial.revision).toMatch(/^[a-f0-9]{64}$/u);
        const overwritten = await service.saveCanvasContent(
          actor,
          canvas.id,
          {
            schemaVersion: 1,
            viewport: { x: 12, y: 34, zoom: 1.2 },
            nodes: [],
            edges: [],
          },
          initial.revision,
        );
        expect(overwritten.revision).not.toBe(initial.revision);
        expect(
          (await service.getCanvas(actor, canvas.id)).content.viewport,
        ).toMatchObject({ x: 12, y: 34, zoom: 1.2 });
        const outputs = (name: string) => ({
          image: {
            id: "image",
            kind: "image" as const,
            url: `oss://project-assets/${name}.png`,
            mimeType: "image/png",
          },
        });
        const store = createCanvasFileStore({ projectRoot });
        const beforeMigration = await store.save(
          canvas.id,
          {
            ...initial.content,
            nodes: [
              {
                id: "image",
                type: "image",
                position: { x: 0, y: 0 },
                data: {
                  outputs: outputs("first"),
                  history: [
                    {
                      id: "previous",
                      createdAt: new Date().toISOString(),
                      outputs: outputs("second"),
                    },
                  ],
                },
              },
            ],
          },
          overwritten.revision,
        );
        expect((await service.getCanvas(actor, canvas.id)).revision).toBe(
          beforeMigration.revision,
        );
        const migrate = () =>
          migrateCanvas(
            {
              blob,
              projectFiles,
              repository,
              localInstance: database.localInstance,
            },
            actor,
            canvas.id,
          );
        expect(await migrate()).toBe(true);
        const row = await repository.findById(instanceId, canvas.id);
        expect(row?.content).toMatchObject({ storage: "project-files" });
        const firstRead = await service.getCanvas(actor, canvas.id);
        expect(firstRead.revision).not.toBe(beforeMigration.revision);
        const migratedOutputs = firstRead.content.nodes.flatMap((node) => [
          ...Object.values(node.data.outputs ?? {}),
          ...Object.values(node.data.history?.[0]?.outputs ?? {}),
        ]);
        expect(migratedOutputs).toHaveLength(2);
        const projectAssetRows: Array<{
          id: string;
          project_id: string;
          relative_path: string;
          write_fingerprint: string;
          file_state: string;
          task_id: string | null;
          byte_size: number;
          bucket: string;
          object_path: string;
        }> = [];
        for (const output of migratedOutputs) {
          expect(output).toMatchObject({
            assetId: expect.any(String),
            metadata: {
              relativePath: expect.stringMatching(
                /^canvas-[a-f0-9-]{36}\.png$/u,
              ),
              storageRef: expect.stringMatching(
                /^oss:\/\/project-assets\/[a-f0-9-]{36}\/project-files\/[a-f0-9-]{36}$/u,
              ),
            },
          });
          const assetId = output.assetId as string;
          const relativePath = String(output.metadata?.relativePath);
          const indexed = await database.persistence
            .forInstance(instanceId)
            .queryOne<(typeof projectAssetRows)[number]>(
              "select id, project_id, relative_path, write_fingerprint, file_state, task_id, byte_size::int as byte_size, bucket, object_path from public.asset_objects where instance_id=:instance and id=$1",
              [assetId],
            );
          if (!indexed) throw new Error("项目文件索引行缺失");
          projectAssetRows.push(indexed);
          expect(indexed).toMatchObject({
            id: assetId,
            project_id: project.id,
            relative_path: relativePath,
            file_state: "ready",
            task_id: null,
            bucket: "project-assets",
            object_path: `${instanceId}/project-files/${assetId}`,
          });
          const bytes = await readFile(join(projectRoot, relativePath));
          expect(createHash("sha256").update(bytes).digest("hex")).toBe(
            indexed.write_fingerprint,
          );
          expect(indexed.byte_size).toBe(bytes.byteLength);
        }
        expect(
          projectAssetRows.map((row) => row.write_fingerprint).sort(),
        ).toEqual(
          [...sourceBytes.values()]
            .map((bytes) => createHash("sha256").update(bytes).digest("hex"))
            .sort(),
        );
        const fileStats = await Promise.all(
          migratedOutputs.map((output) =>
            stat(join(projectRoot, String(output.metadata?.relativePath)), {
              bigint: true,
            }).then(({ ino, size, mtimeNs }) => ({ ino, size, mtimeNs })),
          ),
        );
        expect(await migrate()).toBe(false);
        const secondRead = await service.getCanvas(actor, canvas.id);
        expect(secondRead.revision).toBe(firstRead.revision);
        const originalNodes = (await store.read(canvas.id))?.content.nodes;
        const saved = await service.saveCanvasContent(
          actor,
          canvas.id,
          secondRead.content,
          secondRead.revision,
        );
        expect((await store.read(canvas.id))?.content.nodes).toEqual(
          originalNodes,
        );
        const historyImage =
          secondRead.content.nodes[0]?.data.history?.[0]?.outputs.image;
        if (!historyImage?.metadata) throw new Error("历史素材登记信息缺失");
        historyImage.metadata.version = "0".repeat(64);
        await expect(
          service.saveCanvasContent(
            actor,
            canvas.id,
            secondRead.content,
            saved.revision,
          ),
        ).rejects.toMatchObject({ code: "file_conflict" });
        expect(
          await Promise.all(
            migratedOutputs.map((output) =>
              stat(join(projectRoot, String(output.metadata?.relativePath)), {
                bigint: true,
              }).then(({ ino, size, mtimeNs }) => ({ ino, size, mtimeNs })),
            ),
          ),
        ).toEqual(fileStats);
        for (const [objectPath, bytes] of sourceBytes) {
          expect(Buffer.from(await legacyBucket.download(objectPath))).toEqual(
            bytes,
          );
          expect(
            Buffer.from(
              await blob.bucket("project-assets").download(objectPath),
            ),
          ).toEqual(bytes);
        }
        await expect(
          projectFiles.read(
            { ...actor, instanceId: randomUUID() },
            migratedOutputs[0]!.assetId as string,
          ),
        ).rejects.toThrow();
        const foreign = randomUUID();
        expect(await repository.findById(foreign, canvas.id)).toBeNull();
        expect(await repository.recordFileIndex(foreign, canvas.id)).toBe(0);
      } finally {
        await database.close();
      }
    });
  },
);
