import { extname, join } from "node:path";
import type {
  CanvasContent,
  CanvasNode,
  CanvasNodeOutputItem,
} from "@kenfutwork/shared";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import {
  fingerprintOf,
  validateRelativePath,
} from "../project-files/filesystem.js";
import {
  ProjectFileError,
  type ProjectFileService,
} from "../project-files/types.js";
import type { ProjectService } from "../projects/project-service.js";
import { resolveProjectWorkDirectory } from "../projects/work-dir.js";
import { canvasArchive } from "./export-archive.js";
import { createCanvasFileStore } from "./file-store.js";
import type { CanvasRepository } from "./repository.js";

export interface CanvasAssetLocations {
  move(
    actor: LocalActor,
    canvasId: string,
    assetId: string,
    input: {
      relativePath: string;
      expectedRelativePath: string;
      expectedVersion: string;
      expectedRevision: string;
    },
    beforePublish?: () => Promise<void>,
  ): Promise<import("../project-files/types.js").ProjectFileReceipt>;
  export(
    actor: LocalActor,
    canvasId: string,
    expectedRevision: string,
    beforePublish?: () => Promise<void>,
  ): Promise<{ filename: string; bytes: Uint8Array; revision: string }>;
  restoreReferences(
    actor: LocalActor,
    canvasId: string,
    expectedRevision: string,
    beforePublish?: () => Promise<void>,
  ): Promise<{ revision: string; assetIds: string[] }>;
}

const conflict = () =>
  new ProjectFileError("file_conflict", "画布布局已改变，请重新加载");
const fileIdPattern =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

export function outputAssetId(
  actor: LocalActor,
  output: CanvasNodeOutputItem,
): string | null {
  if (
    typeof output.assetId === "string" &&
    fileIdPattern.test(output.assetId)
  ) {
    return output.assetId;
  }
  const metaAssetId = output.metadata?.assetId;
  if (typeof metaAssetId === "string" && fileIdPattern.test(metaAssetId)) {
    return metaAssetId;
  }
  const prefix = `oss://project-assets/${actor.instanceId}/project-files/`;
  const storageRef =
    typeof output.metadata?.storageRef === "string"
      ? output.metadata.storageRef
      : output.url;
  if (typeof storageRef === "string" && storageRef.startsWith(prefix)) {
    const id = storageRef.slice(prefix.length);
    if (fileIdPattern.test(id)) return id;
  }
  return null;
}

async function mapNodeOutputsAsync(
  node: CanvasNode,
  transform: (output: CanvasNodeOutputItem) => Promise<CanvasNodeOutputItem>,
): Promise<CanvasNode> {
  let changed = false;
  let nextOutputs = node.data.outputs;
  if (node.data.outputs) {
    const mapped: Record<string, CanvasNodeOutputItem> = {};
    for (const [key, item] of Object.entries(node.data.outputs)) {
      const nextItem = await transform(item);
      if (nextItem !== item) changed = true;
      mapped[key] = nextItem;
    }
    if (changed) nextOutputs = mapped;
  }

  let historyChanged = false;
  let nextHistory = node.data.history;
  if (node.data.history) {
    nextHistory = await Promise.all(
      node.data.history.map(async (entry) => {
        const mappedOutputs: Record<string, CanvasNodeOutputItem> = {};
        let entryChanged = false;
        for (const [key, item] of Object.entries(entry.outputs)) {
          const nextItem = await transform(item);
          if (nextItem !== item) entryChanged = true;
          mappedOutputs[key] = nextItem;
        }
        if (!entryChanged) return entry;
        historyChanged = true;
        return { ...entry, outputs: mappedOutputs };
      }),
    );
  }

  if (!changed && !historyChanged) return node;
  return {
    ...node,
    data: {
      ...node.data,
      ...(nextOutputs ? { outputs: nextOutputs } : {}),
      ...(nextHistory ? { history: nextHistory } : {}),
    },
  };
}

export function createCanvasAssetLocations(deps: {
  canvases: Pick<
    CanvasRepository,
    "findById" | "claimRoot" | "withDocumentLock" | "notifyChanged"
  >;
  localInstance: Pick<LocalInstanceService, "resolve">;
  projects: Pick<ProjectService, "getProject">;
  exportMaxBytes(actor: LocalActor): Promise<number>;
  projectFiles: Pick<
    ProjectFileService,
    "inspect" | "read" | "restoreIndex" | "move"
  >;
}): CanvasAssetLocations {
  async function snapshot(
    actor: LocalActor,
    canvasId: string,
    expectedRevision: string,
    beforePublish?: () => Promise<void>,
  ) {
    await beforePublish?.();
    const instance = await deps.localInstance.resolve(actor);
    const row = await deps.canvases.findById(actor.instanceId, canvasId);
    if (!row) throw new ProjectFileError("not_found", "画布不存在", 404);
    await deps.projects.getProject(actor, row.project_id);
    const root = await deps.canvases.claimRoot(
      actor.instanceId,
      canvasId,
      (workDir) =>
        resolveProjectWorkDirectory({
          instanceId: instance.instanceId,
          projectId: row.project_id,
          sandboxRoot: join(instance.dataDir, "sandbox"),
          workDir,
        }),
    );
    const stored = await createCanvasFileStore({ projectRoot: root }).read(
      canvasId,
    );
    if (!stored)
      throw new ProjectFileError(
        "file_missing",
        "画布布局文件缺失，请恢复已登记的布局",
      );
    if (stored.revision !== expectedRevision) throw conflict();
    await beforePublish?.();
    return { content: stored.content, projectId: row.project_id, root };
  }

  async function unchanged(
    actor: LocalActor,
    canvasId: string,
    revision: string,
  ) {
    await snapshot(actor, canvasId, revision);
  }

  const service: CanvasAssetLocations = {
    async move(actor, canvasId, assetId, input, beforePublish) {
      const { content, projectId, root } = await snapshot(
        actor,
        canvasId,
        input.expectedRevision,
        beforePublish,
      );
      const location = await deps.projectFiles.inspect(actor, assetId);
      if (
        location.projectId !== projectId ||
        location.relativePath !== input.expectedRelativePath ||
        location.version !== input.expectedVersion ||
        (location.canvasId != null && location.canvasId !== canvasId)
      ) {
        throw new ProjectFileError(
          "file_conflict",
          "素材归属、位置或版本已改变，请重新加载",
        );
      }

      let references = 0;
      const nodes = await Promise.all(
        content.nodes.map((node) =>
          mapNodeOutputsAsync(node, async (output) => {
            if (outputAssetId(actor, output) !== assetId) return output;
            const meta = output.metadata ?? {};
            if (
              meta.relativePath !== input.expectedRelativePath ||
              meta.version !== input.expectedVersion
            ) {
              throw new ProjectFileError(
                "file_conflict",
                "画布中的素材位置或版本已改变，请重新加载",
              );
            }
            references++;
            return {
              ...output,
              metadata: { ...meta, relativePath: input.relativePath },
            };
          }),
        ),
      );
      if (references === 0) {
        throw new ProjectFileError("file_missing", "该素材不在当前画布中");
      }

      let moved = false;
      try {
        await createCanvasFileStore({
          projectRoot: root,
          ...(beforePublish ? { beforePublish } : {}),
        }).update(
          canvasId,
          { ...content, nodes },
          input.expectedRevision,
          async () => {
            await beforePublish?.();
            await deps.projectFiles.move(
              actor,
              assetId,
              input.relativePath,
              {
                expectedRelativePath: input.expectedRelativePath,
                expectedVersion: input.expectedVersion,
              },
              beforePublish,
            );
            moved = true;
          },
        );
      } catch (error) {
        if (!moved) throw error;
        try {
          await deps.projectFiles.move(
            actor,
            assetId,
            input.expectedRelativePath,
            {
              expectedRelativePath: input.relativePath,
              expectedVersion: input.expectedVersion,
            },
          );
        } catch {
          throw new ProjectFileError(
            "file_repair_required",
            `画布布局更新失败，素材可能位于「${input.relativePath}」，原路径为「${input.expectedRelativePath}」，请重新关联。`,
          );
        }
        throw error;
      }
      return deps.projectFiles.inspect(actor, assetId);
    },

    async export(actor, canvasId, expectedRevision, beforePublish) {
      const { content, projectId } = await snapshot(
        actor,
        canvasId,
        expectedRevision,
        beforePublish,
      );
      const maximum = await deps.exportMaxBytes(actor);
      let archiveSize = 1024;
      const oversized = () =>
        new ProjectFileError(
          "file_conflict",
          "导出超过预算，请在设置中调整",
          413,
        );
      if (archiveSize > maximum) throw oversized();

      const assets = new Map<string, { path: string; bytes: Uint8Array }>();
      async function asset(assetId: string, expectedVersion?: unknown) {
        const location = await deps.projectFiles.inspect(actor, assetId);
        if (
          location.projectId !== projectId ||
          (typeof expectedVersion === "string" &&
            expectedVersion !== location.version)
        ) {
          throw new ProjectFileError(
            "file_conflict",
            "画布素材归属或版本已改变",
          );
        }
        if (!assets.has(assetId)) {
          const remaining = maximum - archiveSize - 512;
          if (remaining < 0) throw oversized();
          const bytes = await deps.projectFiles.read(actor, assetId, {
            maxBytes: remaining,
          });
          archiveSize += 512 + Math.ceil(bytes.byteLength / 512) * 512;
          if (archiveSize > maximum) throw oversized();
          if (fingerprintOf(bytes) !== location.version) {
            throw new ProjectFileError(
              "file_conflict",
              "素材文件已改变，请确认该版本",
            );
          }
          const extension = extname(location.relativePath);
          const path = `assets/${assetId}${/^\.[a-zA-Z0-9]{1,10}$/u.test(extension) ? extension : ""}`;
          assets.set(assetId, { path, bytes });
        }
        const stored = assets.get(assetId);
        if (!stored) throw new Error("导出素材缓存缺失。");
        return { ...location, archivePath: stored.path };
      }

      const nodes = await Promise.all(
        content.nodes.map((node) =>
          mapNodeOutputsAsync(node, async (output) => {
            const id = outputAssetId(actor, output);
            if (!id) {
              if (output.kind === "image" || output.kind === "video") {
                throw new ProjectFileError(
                  "file_missing",
                  "画布素材没有已登记的本地文件，请重新关联",
                );
              }
              return output;
            }
            const location = await asset(id, output.metadata?.version);
            const { storageRef: _ref, ...meta } = output.metadata ?? {};
            return {
              ...output,
              assetId: location.assetId,
              url: location.archivePath,
              metadata: {
                ...meta,
                assetId: location.assetId,
                version: location.version,
                relativePath: location.archivePath,
              },
            };
          }),
        ),
      );

      await unchanged(actor, canvasId, expectedRevision);
      await beforePublish?.();
      const exportedDoc: CanvasContent = { ...content, nodes };
      const layout = Buffer.from(JSON.stringify(exportedDoc));
      archiveSize += 512 + Math.ceil(layout.byteLength / 512) * 512;
      if (archiveSize > maximum) throw oversized();
      return {
        filename: `${canvasId}.tar`,
        revision: expectedRevision,
        bytes: canvasArchive([
          { path: "layout.json", bytes: layout },
          ...assets.values(),
        ]),
      };
    },

    async restoreReferences(actor, canvasId, expectedRevision, beforePublish) {
      const { content, projectId } = await snapshot(
        actor,
        canvasId,
        expectedRevision,
        beforePublish,
      );
      const references: Array<{
        assetId: string;
        relativePath: string;
        version?: string;
      }> = [];

      const collect = (output: CanvasNodeOutputItem) => {
        const assetId = outputAssetId(actor, output);
        if (!assetId) {
          if (output.kind === "image" || output.kind === "video") {
            throw new ProjectFileError(
              "file_missing",
              "布局缺少素材身份或确切路径",
            );
          }
          return;
        }
        const relativePath = output.metadata?.relativePath;
        if (typeof relativePath !== "string") {
          throw new ProjectFileError(
            "file_missing",
            "布局缺少素材身份或确切路径",
          );
        }
        validateRelativePath(relativePath);
        const version = output.metadata?.version;
        references.push({
          assetId,
          relativePath,
          ...(typeof version === "string" ? { version } : {}),
        });
      };

      for (const node of content.nodes) {
        for (const output of Object.values(node.data.outputs ?? {})) {
          collect(output);
        }
        for (const entry of node.data.history ?? []) {
          for (const output of Object.values(entry.outputs)) {
            collect(output);
          }
        }
      }

      const restored = await deps.projectFiles.restoreIndex(
        actor,
        projectId,
        references,
        async () => {
          await beforePublish?.();
          await unchanged(actor, canvasId, expectedRevision);
        },
        canvasId,
      );
      await unchanged(actor, canvasId, expectedRevision);
      await beforePublish?.();
      return {
        revision: expectedRevision,
        assetIds: [...new Set(restored.map((file) => file.assetId))],
      };
    },
  };

  const locked = <T>(
    actor: LocalActor,
    canvasId: string,
    guard: (() => Promise<void>) | undefined,
    operation: (authorize: () => Promise<void>) => Promise<T>,
  ) =>
    deps.canvases.withDocumentLock(actor.instanceId, canvasId, (signal) =>
      operation(async () => {
        signal.throwIfAborted();
        await guard?.();
        signal.throwIfAborted();
      }),
    );

  return {
    move: (actor, id, assetId, input, guard) =>
      locked(actor, id, guard, async (authorize) => {
        const moved = await service.move(actor, id, assetId, input, authorize);
        if (input.relativePath !== input.expectedRelativePath) {
          await deps.canvases.notifyChanged(actor.instanceId, id);
        }
        return moved;
      }),
    export: (actor, id, revision, guard) =>
      locked(actor, id, guard, (authorize) =>
        service.export(actor, id, revision, authorize),
      ),
    restoreReferences: (actor, id, revision, guard) =>
      locked(actor, id, guard, async (authorize) => {
        const restored = await service.restoreReferences(
          actor,
          id,
          revision,
          authorize,
        );
        if (restored.assetIds.length) {
          await deps.canvases.notifyChanged(actor.instanceId, id);
        }
        return restored;
      }),
  };
}
