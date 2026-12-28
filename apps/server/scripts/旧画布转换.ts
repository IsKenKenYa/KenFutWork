import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CanvasContent,
  type CanvasNodeOutputItem,
  canvasContentSchema,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import { outputAssetId } from "../src/features/canvas/asset-locations.js";
import {
  canonicalOutputReference,
  type createCanvasService,
  describeOutputProjectFile,
  getOutputStorageRef,
  parseDataURL,
  writeOutputProjectFile,
} from "../src/features/canvas/canvas-service.js";
import { createCanvasFileStore } from "../src/features/canvas/file-store.js";
import { parameterFingerprint } from "../src/features/execution/parameter-fingerprint.js";
import type { LocalActor } from "../src/features/local-instance/types.js";
import { resolveProjectWorkDirectory } from "../src/features/projects/work-dir.js";

type Services = Pick<
  Parameters<typeof createCanvasService>[0],
  "repository" | "localInstance" | "projectFiles" | "blob"
>;

async function migrateOutputs(
  { projectFiles, blob }: Services,
  actor: LocalActor,
  projectId: string,
  canvasId: string,
  content: CanvasContent,
  signal: AbortSignal,
) {
  async function convert(output: CanvasNodeOutputItem, identity: unknown[]) {
    if (canonicalOutputReference(output)) return output;
    const ref = getOutputStorageRef(output);
    const assetId = outputAssetId(actor, output);
    if (assetId) {
      return describeOutputProjectFile(
        projectFiles,
        actor,
        output,
        assetId,
        ref,
      );
    }
    const prefix = "oss://project-assets/";
    let source: { buffer: Uint8Array; mimeType: string };
    if (ref) {
      const path = ref.slice(prefix.length);
      if (
        !ref.startsWith(prefix) ||
        !path ||
        path.includes("/project-files/")
      ) {
        throw new Error(`画布 ${canvasId} 的旧素材位置无效。`);
      }
      source = {
        buffer: await blob.bucket("project-assets").download(path),
        mimeType: output.mimeType ?? "application/octet-stream",
      };
    } else if (output.url?.startsWith("data:")) {
      source = parseDataURL(output.url);
    } else {
      return output;
    }
    // 同一输出重放时复用原素材身份，内容变化由项目文件写入指纹检查。
    const hex = parameterFingerprint([
      "canvas-migration",
      actor.instanceId,
      canvasId,
      ...identity,
    ]);
    const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
    signal.throwIfAborted();
    return writeOutputProjectFile(
      blob,
      projectFiles,
      actor,
      projectId,
      canvasId,
      output,
      source.buffer,
      source.mimeType,
      id,
    );
  }

  let changed = false;
  for (const node of content.nodes) {
    const groups = [
      { id: null, outputs: node.data.outputs ?? {} },
      ...(node.data.history ?? []),
    ];
    for (const group of groups) {
      for (const [key, output] of Object.entries(group.outputs)) {
        signal.throwIfAborted();
        const next = await convert(output, [node.id, group.id, key]);
        if (isDeepStrictEqual(output, next)) continue;
        group.outputs[key] = next;
        changed = true;
      }
    }
  }
  return changed;
}

export async function migrateCanvas(
  services: Services,
  actor: LocalActor,
  canvasId: string,
): Promise<boolean> {
  const { localInstance, repository } = services;
  const { instanceId, dataDir } = await localInstance.resolve(actor);
  return repository.withDocumentLock(instanceId, canvasId, async (signal) => {
    const row = await repository.findById(instanceId, canvasId);
    if (!row) throw new Error(`画布 ${canvasId} 不存在或已删除。`);
    const root = () =>
      repository.claimRoot(instanceId, canvasId, (workDir) =>
        resolveProjectWorkDirectory({
          instanceId,
          projectId: row.project_id,
          sandboxRoot: join(dataDir, "sandbox"),
          workDir,
        }),
      );
    const projectRoot = await root();
    const beforePublish = async () => {
      signal.throwIfAborted();
      if ((await root()) !== projectRoot) throw new Error("画布目录已改变。");
    };
    const store = createCanvasFileStore({ projectRoot, beforePublish });
    let snapshot = await store.read(canvasId);
    const indexed =
      (row.content as { storage?: string } | null)?.storage === "project-files";
    if (!snapshot && indexed) {
      throw new Error(`请先恢复画布 ${canvasId} 的文件。`);
    }
    const databaseContent =
      indexed || isDeepStrictEqual(row.content, {})
        ? null
        : canvasContentSchema.parse(row.content);
    const content =
      databaseContent ??
      snapshot?.content ??
      createEmptyCanvasDocument({ id: canvasId, title: row.name });
    const diverged = snapshot && !isDeepStrictEqual(snapshot.content, content);
    const changed = await migrateOutputs(
      services,
      actor,
      row.project_id,
      canvasId,
      content,
      signal,
    );
    if (indexed && !changed) return false;
    // 允许接续文件已发布、索引尚未登记的迁移，其他版本冲突保留两份原文。
    if (diverged && !isDeepStrictEqual(snapshot?.content, content)) {
      throw new Error(
        `数据库与项目文件的画布内容不同，请核对画布 ${canvasId}。`,
      );
    }
    if (!snapshot || (changed && !diverged)) {
      snapshot = await store.save(
        canvasId,
        content,
        snapshot?.revision ?? null,
      );
    }
    if (!indexed) {
      await store.mutateIndex(canvasId, snapshot.revision, async () => {
        if (!(await repository.recordFileIndex(instanceId, canvasId))) {
          throw new Error(`画布 ${canvasId} 已删除，无法登记文件。`);
        }
      });
    }
    await repository.notifyChanged(instanceId, canvasId);
    return true;
  });
}
