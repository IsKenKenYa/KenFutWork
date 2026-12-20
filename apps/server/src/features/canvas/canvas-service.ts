import { createHash, randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type {
  CanvasContent,
  CanvasCreateRequest,
  CanvasDetail,
  CanvasFolderSyncResponse,
  CanvasNode,
  CanvasNodeAssetSummary,
  CanvasNodeAssetUploadRequest,
  CanvasNodeOutputItem,
  CanvasRenameRequest,
  CanvasSummary,
} from "@kenfutwork/shared";
import {
  canvasContentSchema,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";
import type { BlobStore } from "../blob/types.js";
import type {
  LocalActor,
  LocalInstanceService,
} from "../local-instance/types.js";
import type { ProjectFileService } from "../project-files/types.js";
import { ProjectFileError } from "../project-files/types.js";
import type { ProjectService } from "../projects/project-service.js";
import { resolveProjectWorkDirectory } from "../projects/work-dir.js";
import type { SettingsService } from "../settings/settings-service.js";
import {
  type CanvasContentStore,
  insertImageElement,
  insertVideoElement,
} from "./canvas-element-writer.js";
import {
  CanvasFileStoreError,
  type CanvasWorkspaceStorageDriver,
  localFolderCanvasStorageDriver,
} from "./file-store.js";
import { createCanvasNodeAssetStore } from "./node-asset-store.js";
import type { CanvasRepository } from "./repository.js";

export class CanvasServiceError extends Error {
  readonly statusCode: number;
  readonly code:
    | "canvas_not_found"
    | "canvas_save_failed"
    | "canvas_file_missing";

  constructor(
    code: "canvas_not_found" | "canvas_save_failed" | "canvas_file_missing",
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.name = "CanvasServiceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type ImageInsertRequest = {
  insertionId?: string;
  canvasId: string;
  objectPath: string;
  width: number;
  height: number;
  mimeType: string;
  title?: string;
  placement?: { x: number; y: number; width: number; height: number };
};

export type VideoInsertRequest = {
  insertionId?: string;
  canvasId: string;
  assetId?: string;
  signedUrl: string;
  width: number;
  height: number;
  mimeType: string;
  durationSeconds?: number;
  title?: string;
  prompt?: string;
  placement?: { x: number; y: number; width: number; height: number };
};

export type CanvasService = {
  listCanvases(
    actor: LocalActor,
    projectId: string,
    query?: string,
  ): Promise<CanvasSummary[]>;
  syncFolderCanvases?(
    actor: LocalActor,
    projectId: string,
  ): Promise<CanvasFolderSyncResponse>;
  createCanvas(
    actor: LocalActor,
    projectId: string,
    input: CanvasCreateRequest,
    beforePublish?: () => Promise<void>,
  ): Promise<CanvasDetail>;
  renameCanvas(
    actor: LocalActor,
    canvasId: string,
    input: CanvasRenameRequest,
    beforePublish?: () => Promise<void>,
  ): Promise<CanvasDetail>;
  deleteCanvas(
    actor: LocalActor,
    canvasId: string,
    expectedRevision: string,
    beforePublish?: () => Promise<void>,
  ): Promise<void>;
  /** 服务端消费者读取权威布局，保留素材逻辑URI，不解析下载或签名URL。 */
  readCanvasContent(
    actor: LocalActor,
    canvasId: string,
    beforePublish?: () => Promise<void>,
  ): Promise<CanvasContent>;
  getCanvas(
    actor: LocalActor,
    canvasId: string,
    beforePublish?: () => Promise<void>,
  ): Promise<CanvasDetail>;
  /** 只读轻量获取当前权威文件修订号（供 WS 恢复订阅核对版本）。 */
  readCanvasRevision?(
    actor: LocalActor,
    canvasId: string,
  ): Promise<string | null>;
  saveCanvasContent(
    actor: LocalActor,
    canvasId: string,
    content: CanvasContent,
    expectedRevision: string | null,
    beforePublish?: () => Promise<void>,
  ): Promise<{ revision: string; fileReferences: Record<string, string> }>;
  /** 生成物落画布：读-改-写内容并追加节点（工作区作用域由服务解析）。 */
  insertImageElement(
    actor: LocalActor,
    request: ImageInsertRequest,
    beforePublish?: () => Promise<void>,
  ): Promise<{ elementId: string }>;
  insertVideoElement(
    actor: LocalActor,
    request: VideoInsertRequest,
    beforePublish?: () => Promise<void>,
  ): Promise<{ elementId: string }>;
  listNodeAssets?(
    actor: LocalActor,
    canvasId: string,
    nodeId: string,
  ): Promise<CanvasNodeAssetSummary[]>;
  uploadNodeAsset?(
    actor: LocalActor,
    canvasId: string,
    nodeId: string,
    input: CanvasNodeAssetUploadRequest,
  ): Promise<CanvasNodeAssetSummary>;
  readNodeAsset?(
    actor: LocalActor,
    canvasId: string,
    nodeId: string,
    assetName: string,
  ): Promise<{
    assetName: string;
    mimeType: string;
    sizeBytes: number;
    bytes: Uint8Array;
  } | null>;
  deleteNodeAsset?(
    actor: LocalActor,
    canvasId: string,
    nodeId: string,
    assetName: string,
  ): Promise<boolean>;
};

const OSS_MARKER_PREFIX = "oss://";
const PROJECT_FILE_BUCKET = "project-assets";
const UUID_PATTERN =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const PROJECT_FILE_ASSET_ID =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;

async function canvasFilePresent(
  projectRoot: string,
  canvasId: string,
): Promise<boolean> {
  try {
    return (
      await stat(
        join(projectRoot, ".kenfutwork", "canvases", `${canvasId}.json`),
      )
    ).isFile();
  } catch {
    return false;
  }
}

export function createCanvasService(options: {
  blob: BlobStore;
  repository: CanvasRepository;
  localInstance: LocalInstanceService;
  projects: Pick<ProjectService, "getProject">;
  projectFiles: ProjectFileService;
  settings?: Pick<SettingsService, "getInstanceSettings"> | undefined;
  storageDriver?: CanvasWorkspaceStorageDriver | undefined;
}): CanvasService {
  const { repository, localInstance, projects } = options;
  const storageDriver = options.storageDriver ?? localFolderCanvasStorageDriver;

  const owned = async (
    actor: LocalActor,
    canvasId: string,
    readOnly = false,
  ) => {
    const instance = await localInstance.resolve(actor);
    const row = await repository.findById(instance.instanceId, canvasId);
    if (!row) {
      throw new CanvasServiceError(
        "canvas_not_found",
        "画布不存在或已删除。",
        404,
      );
    }
    const project = await projects.getProject(actor, row.project_id);
    const resolveDefault = (workDir: string | null) =>
      resolveProjectWorkDirectory({
        instanceId: instance.instanceId,
        projectId: row.project_id,
        sandboxRoot: join(instance.dataDir, "sandbox"),
        workDir,
      });

    if (
      readOnly &&
      typeof row.root_directory === "string" &&
      row.root_directory.length > 0 &&
      (project.enabled_modes.includes("design") ||
        project.enabled_modes.includes("flow"))
    ) {
      try {
        const resolvedRoot = await resolveDefault(project.work_dir ?? null);
        if (
          (!project.work_dir || project.work_dir === resolvedRoot) &&
          row.root_directory === resolvedRoot
        ) {
          return {
            instanceId: instance.instanceId,
            row,
            project,
            projectRoot: resolvedRoot,
          };
        }
      } catch {
        // 交由 claimRoot 统一产出既有错误口径。
      }
    }
    const projectRoot = await repository.claimRoot(
      instance.instanceId,
      canvasId,
      resolveDefault,
    );
    return { instanceId: instance.instanceId, row, project, projectRoot };
  };

  const tryReadCleanSnapshot = async (
    actor: LocalActor,
    canvasId: string,
    beforePublish?: () => Promise<void>,
  ) => {
    await beforePublish?.();
    const location = await owned(actor, canvasId, true);
    const indexed =
      (location.row.content as { storage?: string } | null)?.storage ===
      "project-files";
    if (!indexed) return null;
    const store = storageDriver.createFileStore({
      projectRoot: location.projectRoot,
    });
    const snapshot = await store.read(canvasId);
    if (!snapshot) {
      throw new CanvasServiceError(
        "canvas_file_missing",
        "画布文件缺失，请恢复项目中的画布文件。",
        409,
      );
    }
    if (needsLoadMigration(snapshot.content)) return null;
    return { ...location, snapshot };
  };

  const load = async (
    actor: LocalActor,
    canvasId: string,
    beforePublish?: () => Promise<void>,
  ) => {
    await beforePublish?.();
    const location = await owned(actor, canvasId);
    const store = storageDriver.createFileStore({
      projectRoot: location.projectRoot,
      beforePublish: async () => {
        await beforePublish?.();
        const current = await owned(actor, canvasId);
        if (current.projectRoot !== location.projectRoot) {
          throw new CanvasFileStoreError(
            "revision_conflict",
            "项目目录已改变，请重新加载画布。",
          );
        }
      },
    });
    let snapshot = await store.read(canvasId);
    const indexed =
      (location.row.content as { storage?: string } | null)?.storage ===
      "project-files";
    if (!snapshot && indexed) {
      throw new CanvasServiceError(
        "canvas_file_missing",
        "画布文件缺失，请恢复项目中的画布文件。",
        409,
      );
    }
    if (!snapshot && !indexed) {
      const legacy = await extractFilesToStorage(
        options.blob,
        options.projectFiles,
        actor,
        location.row.project_id,
        canvasId,
        toCanvasContent(location.row.content, {
          id: canvasId,
          title: location.row.name,
        }),
      );
      try {
        snapshot = await store.save(canvasId, legacy, null);
      } catch (error) {
        if (
          !(error instanceof CanvasFileStoreError) ||
          error.code !== "revision_conflict"
        ) {
          throw error;
        }
        snapshot = await store.read(canvasId);
        if (!snapshot) throw error;
      }
    }
    if (!snapshot) {
      throw new CanvasServiceError(
        "canvas_file_missing",
        "画布文件缺失，请恢复项目中的画布文件。",
        409,
      );
    }

    let migrated: CanvasContent;
    try {
      migrated = await extractFilesToStorage(
        options.blob,
        options.projectFiles,
        actor,
        location.row.project_id,
        canvasId,
        snapshot.content,
        undefined,
        true,
      );
    } catch (error) {
      if (!missingRegisteredFile(error)) throw error;
      migrated = snapshot.content;
    }

    migrated = await refreshVideoReferences(
      options.projectFiles,
      actor,
      migrated,
      true,
    );
    if (JSON.stringify(migrated) !== JSON.stringify(snapshot.content)) {
      snapshot = await store.save(canvasId, migrated, snapshot.revision);
    }
    if (!indexed) {
      await owned(actor, canvasId);
      if (!(await repository.recordFileIndex(location.instanceId, canvasId))) {
        throw new CanvasServiceError(
          "canvas_not_found",
          "画布已删除，导入未登记。",
          404,
        );
      }
    }
    return { ...location, store, snapshot };
  };

  const contentStore = (
    actor: LocalActor,
    beforePublish?: () => Promise<void>,
  ): CanvasContentStore => ({
    readContent: async (canvasId) =>
      (await load(actor, canvasId, beforePublish)).snapshot.content,
    appendContent: async (canvasId, input) => {
      const { store, snapshot, row } = await load(
        actor,
        canvasId,
        beforePublish,
      );
      if (!input.nodes?.length && !input.edges?.length) return;
      const prepared = await extractFilesToStorage(
        options.blob,
        options.projectFiles,
        actor,
        row.project_id,
        canvasId,
        {
          ...createEmptyCanvasDocument({ id: canvasId }),
          nodes: [...(input.nodes ?? [])],
          edges: [...(input.edges ?? [])],
        },
        snapshot.content,
      );
      await store.appendLatest(canvasId, {
        nodes: prepared.nodes,
        edges: prepared.edges,
      });
    },
  });

  const service: CanvasService = {
    async listCanvases(actor, projectId, query) {
      const instance = await localInstance.resolve(actor);
      const project = await projects.getProject(actor, projectId);
      const defaultRoot = resolve(
        join(instance.dataDir, "sandbox"),
        instance.instanceId,
        projectId,
      );
      return Promise.all(
        (await repository.list(actor.instanceId, projectId, query)).map(
          async (row) => {
            const indexed =
              (row.content as { storage?: string } | null)?.storage ===
              "project-files";
            return {
              id: row.id,
              name: row.name,
              isPrimary: row.is_primary ?? false,
              fileMissing: indexed
                ? !(await canvasFilePresent(
                    row.root_directory || project.work_dir || defaultRoot,
                    row.id,
                  ))
                : false,
            };
          },
        ),
      );
    },

    async syncFolderCanvases(actor, projectId) {
      if (!repository.registerDiscoveredFile) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "本地目录画布同步未启用。",
          503,
        );
      }
      const instance = await localInstance.resolve(actor);
      const project = await projects.getProject(actor, projectId);
      if (
        !project.enabled_modes.includes("design") &&
        !project.enabled_modes.includes("flow")
      ) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "请先为项目启用Design。",
          403,
        );
      }
      const projectRoot = await resolveProjectWorkDirectory({
        instanceId: instance.instanceId,
        projectId,
        sandboxRoot: join(instance.dataDir, "sandbox"),
        workDir: project.work_dir ?? null,
      });
      const files = await storageDriver.listCanvasFiles(projectRoot);
      const existingRows = await repository.list(actor.instanceId, projectId);
      const existingIds = new Set(existingRows.map((row) => row.id));
      const discoveredIds: string[] = [];
      for (const file of files) {
        if (existingIds.has(file.canvasId)) continue;
        // public.canvases.id 为 uuid 列，仅自动登记合法 UUID 文件名以保证读写路径一致。
        if (!UUID_PATTERN.test(file.canvasId)) continue;
        const inserted = await repository.registerDiscoveredFile({
          instanceId: actor.instanceId,
          projectId,
          canvasId: file.canvasId,
          name: file.title,
          rootDirectory: projectRoot,
        });
        if (inserted) {
          discoveredIds.push(inserted.id);
          existingIds.add(inserted.id);
        }
      }
      const canvases = await service.listCanvases(actor, projectId);
      return {
        syncedCount: discoveredIds.length,
        discoveredIds,
        canvases,
        projectRoot,
        storageDriver: storageDriver.kind,
      };
    },

    async createCanvas(actor, projectId, input, beforePublish) {
      await localInstance.resolve(actor);
      const project = await projects.getProject(actor, projectId);
      if (
        !project.enabled_modes.includes("design") &&
        !project.enabled_modes.includes("flow")
      ) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "请先为项目启用Design。",
          403,
        );
      }
      await beforePublish?.();
      const row = await repository.create({
        instanceId: actor.instanceId,
        projectId,
        canvasId: input.requestId ?? randomUUID(),
        name: input.name,
      });
      if (!row) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "画布创建请求已失效，请重新创建。",
          409,
        );
      }
      await load(actor, row.id, beforePublish);
      return this.getCanvas(actor, row.id, beforePublish);
    },

    async renameCanvas(actor, canvasId, input, beforePublish) {
      const { store } = await load(actor, canvasId, beforePublish);
      await store.mutateIndex(canvasId, input.expectedRevision, async () => {
        await beforePublish?.();
        if (
          !(await repository.rename(
            actor.instanceId,
            canvasId,
            input.expectedName,
            input.name,
          ))
        ) {
          throw new CanvasFileStoreError(
            "revision_conflict",
            "画布名称已改变，请重新加载后命名。",
          );
        }
      });
      return this.getCanvas(actor, canvasId, beforePublish);
    },

    async deleteCanvas(actor, canvasId, expectedRevision, beforePublish) {
      const { store } = await load(actor, canvasId, beforePublish);
      await store.mutateIndex(canvasId, expectedRevision, async () => {
        await beforePublish?.();
        if (!(await repository.remove(actor.instanceId, canvasId))) {
          throw new CanvasServiceError(
            "canvas_not_found",
            "画布已删除，请选择其他画布。",
            404,
          );
        }
      });
    },

    readCanvasContent: async (actor, canvasId, beforePublish) =>
      (await load(actor, canvasId, beforePublish)).snapshot.content,

    async getCanvas(actor, canvasId, beforePublish) {
      const { row, snapshot } = await load(actor, canvasId, beforePublish);
      return {
        id: row.id,
        name: row.name,
        projectId: row.project_id,
        content: await resolveFilesFromStorage(
          options.blob,
          options.projectFiles,
          actor,
          snapshot.content,
        ),
        revision: snapshot.revision,
      };
    },

    async saveCanvasContent(
      actor,
      canvasId,
      content,
      expectedRevision,
      beforePublish,
    ) {
      const { store, snapshot, row } = await load(
        actor,
        canvasId,
        beforePublish,
      );
      if (snapshot.revision !== expectedRevision) {
        throw new CanvasFileStoreError(
          "revision_conflict",
          "画布文件已改变，请重新加载后保存。",
        );
      }
      const extracted = await extractFilesToStorage(
        options.blob,
        options.projectFiles,
        actor,
        row.project_id,
        canvasId,
        content,
        snapshot.content,
      );
      const lean = await refreshVideoReferences(
        options.projectFiles,
        actor,
        extracted,
        false,
      );
      const saved = await store.save(canvasId, lean, expectedRevision);
      return {
        revision: saved.revision,
        fileReferences: collectFileReferences(saved.content),
      };
    },

    insertImageElement: (actor, request, beforePublish) =>
      insertImageElement(
        contentStore(actor, beforePublish),
        request,
        request.placement,
      ),

    insertVideoElement: async (actor, request, beforePublish) => {
      if (!request.assetId) {
        return insertVideoElement(
          contentStore(actor, beforePublish),
          request,
          request.placement,
        );
      }
      const { row } = await owned(actor, request.canvasId);
      const location = await options.projectFiles.inspect(
        actor,
        request.assetId,
      );
      if (location.projectId !== row.project_id) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "视频文件不属于当前画布项目。",
          409,
        );
      }
      return insertVideoElement(
        contentStore(actor, beforePublish),
        {
          ...request,
          signedUrl: await options.blob
            .bucket(location.bucket)
            .resolveUrl(location.objectPath),
          relativePath: location.relativePath,
          assetVersion: location.version,
        },
        request.placement,
      );
    },

    async listNodeAssets(actor, canvasId, nodeId) {
      const location = await owned(actor, canvasId, true);
      return createCanvasNodeAssetStore({
        projectRoot: location.projectRoot,
      }).listAssets(canvasId, nodeId);
    },

    async uploadNodeAsset(actor, canvasId, nodeId, input) {
      const [location, currentSettings] = await Promise.all([
        owned(actor, canvasId),
        options.settings?.getInstanceSettings(actor, actor.instanceId),
      ]);
      const decoded = parseBase64Payload(input.contentBase64);
      return createCanvasNodeAssetStore({
        projectRoot: location.projectRoot,
        ...(currentSettings
          ? { maxAssetBytes: currentSettings.canvasNodeAssetMaxBytes }
          : {}),
      }).saveAsset(canvasId, nodeId, {
        bytes: decoded,
        mimeType: input.mimeType,
        filename: input.filename,
        historyId: input.historyId,
      });
    },

    async readNodeAsset(actor, canvasId, nodeId, assetName) {
      const location = await owned(actor, canvasId, true);
      return createCanvasNodeAssetStore({
        projectRoot: location.projectRoot,
      }).readAsset(canvasId, nodeId, assetName);
    },

    async deleteNodeAsset(actor, canvasId, nodeId, assetName) {
      const location = await owned(actor, canvasId);
      return createCanvasNodeAssetStore({
        projectRoot: location.projectRoot,
      }).deleteAsset(canvasId, nodeId, assetName);
    },
  };

  const locked = <T>(
    actor: LocalActor,
    canvasId: string,
    guard: (() => Promise<void>) | undefined,
    operation: (authorize: () => Promise<void>) => Promise<T>,
  ) =>
    repository.withDocumentLock(actor.instanceId, canvasId, (signal) =>
      operation(async () => {
        signal.throwIfAborted();
        await guard?.();
        signal.throwIfAborted();
      }),
    );

  return {
    ...service,
    readCanvasContent: async (actor, id, guard) => {
      const fast = await tryReadCleanSnapshot(actor, id, guard);
      if (fast) return fast.snapshot.content;
      return locked(actor, id, guard, (authorize) =>
        service.readCanvasContent(actor, id, authorize),
      );
    },
    getCanvas: async (actor, id, guard) => {
      const fast = await tryReadCleanSnapshot(actor, id, guard);
      if (fast) {
        return {
          id: fast.row.id,
          name: fast.row.name,
          projectId: fast.row.project_id,
          content: await resolveFilesFromStorage(
            options.blob,
            options.projectFiles,
            actor,
            fast.snapshot.content,
          ),
          revision: fast.snapshot.revision,
        };
      }
      return locked(actor, id, guard, (authorize) =>
        service.getCanvas(actor, id, authorize),
      );
    },
    readCanvasRevision: async (actor, id) => {
      try {
        const fast = await tryReadCleanSnapshot(actor, id);
        return fast?.snapshot.revision ?? null;
      } catch {
        return null;
      }
    },
    createCanvas: (actor, projectId, input, guard) => {
      const request = { ...input, requestId: input.requestId ?? randomUUID() };
      return locked(actor, request.requestId, guard, async (authorize) => {
        const previous = await repository.findById(
          actor.instanceId,
          request.requestId,
        );
        const created = await service.createCanvas(
          actor,
          projectId,
          request,
          authorize,
        );
        if (!previous) {
          await repository.notifyChanged(actor.instanceId, created.id);
        }
        return created;
      });
    },
    saveCanvasContent: (actor, id, content, revision, guard) =>
      locked(actor, id, guard, async (authorize) => {
        const saved = await service.saveCanvasContent(
          actor,
          id,
          content,
          revision,
          authorize,
        );
        if (saved.revision !== revision) {
          await repository.notifyChanged(actor.instanceId, id);
        }
        return saved;
      }),
    renameCanvas: (actor, id, input, guard) =>
      locked(actor, id, guard, async (authorize) => {
        const renamed = await service.renameCanvas(actor, id, input, authorize);
        if (input.expectedName !== input.name) {
          await repository.notifyChanged(actor.instanceId, id);
        }
        return renamed;
      }),
    deleteCanvas: (actor, id, revision, guard) =>
      locked(actor, id, guard, async (authorize) => {
        await service.deleteCanvas(actor, id, revision, authorize);
        await repository.notifyChanged(actor.instanceId, id);
      }),
    insertImageElement: (actor, input, guard) =>
      locked(actor, input.canvasId, guard, async (authorize) => {
        const previous = await service.getCanvas(
          actor,
          input.canvasId,
          authorize,
        );
        const inserted = await service.insertImageElement(
          actor,
          input,
          authorize,
        );
        const current = await service.getCanvas(
          actor,
          input.canvasId,
          authorize,
        );
        if (previous.revision !== current.revision) {
          await repository.notifyChanged(actor.instanceId, input.canvasId);
        }
        return inserted;
      }),
    insertVideoElement: (actor, input, guard) =>
      locked(actor, input.canvasId, guard, async (authorize) => {
        const previous = await service.getCanvas(
          actor,
          input.canvasId,
          authorize,
        );
        const inserted = await service.insertVideoElement(
          actor,
          input,
          authorize,
        );
        const current = await service.getCanvas(
          actor,
          input.canvasId,
          authorize,
        );
        if (previous.revision !== current.revision) {
          await repository.notifyChanged(actor.instanceId, input.canvasId);
        }
        return inserted;
      }),
  };
}

function parseBase64Payload(raw: string): Buffer {
  const cleaned = raw.trim();
  if (
    !cleaned ||
    cleaned.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(cleaned)
  ) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "节点资产 Base64 内容格式无效。",
      400,
    );
  }
  return Buffer.from(cleaned, "base64");
}

function missingRegisteredFile(error: unknown): boolean {
  return (
    error instanceof ProjectFileError &&
    (error.code === "file_missing" || error.code === "not_found")
  );
}

function toCanvasContent(
  value: unknown,
  fallback?: { id?: string; title?: string },
): CanvasContent {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value).length === 0)
  ) {
    return createEmptyCanvasDocument(fallback);
  }
  try {
    return canvasContentSchema.parse(value);
  } catch {
    throw new CanvasFileStoreError(
      "invalid_content",
      "画布文件内容无效或为发布前旧格式，请删除后重建画布。",
    );
  }
}

function canonicalOutputReference(output: CanvasNodeOutputItem): boolean {
  const meta = output.metadata;
  return Boolean(
    meta &&
      typeof meta.assetId === "string" &&
      typeof meta.relativePath === "string" &&
      typeof meta.version === "string",
  );
}

function getOutputStorageRef(output: CanvasNodeOutputItem): string | undefined {
  const metaRef = output.metadata?.storageRef;
  if (typeof metaRef === "string" && metaRef.startsWith(OSS_MARKER_PREFIX)) {
    return metaRef;
  }
  if (
    typeof output.url === "string" &&
    output.url.startsWith(OSS_MARKER_PREFIX)
  ) {
    return output.url;
  }
  return undefined;
}

function collectFileReferences(content: CanvasContent): Record<string, string> {
  const refs: Record<string, string> = {};
  for (const node of content.nodes) {
    for (const [key, output] of Object.entries(node.data.outputs ?? {})) {
      const ref = getOutputStorageRef(output);
      if (ref) refs[`${node.id}:${key}`] = ref;
    }
  }
  return refs;
}

async function mapOutputsRecord(
  record: Record<string, CanvasNodeOutputItem>,
  transform: (
    key: string,
    output: CanvasNodeOutputItem,
  ) => Promise<CanvasNodeOutputItem>,
): Promise<{
  changed: boolean;
  outputs: Record<string, CanvasNodeOutputItem>;
}> {
  let changed = false;
  const entries = await Promise.all(
    Object.entries(record).map(async ([key, item]) => {
      const next = await transform(key, item);
      if (next !== item) changed = true;
      return [key, next] as const;
    }),
  );
  return {
    changed,
    outputs: changed ? Object.fromEntries(entries) : record,
  };
}

async function mapDocumentOutputs(
  content: CanvasContent,
  transform: (
    node: CanvasNode,
    key: string,
    output: CanvasNodeOutputItem,
  ) => Promise<CanvasNodeOutputItem>,
): Promise<CanvasContent> {
  let anyChanged = false;
  const nodes = await Promise.all(
    content.nodes.map(async (node) => {
      let nodeChanged = false;
      let nextOutputs = node.data.outputs;
      if (node.data.outputs) {
        const result = await mapOutputsRecord(node.data.outputs, (key, item) =>
          transform(node, key, item),
        );
        nodeChanged = result.changed;
        if (result.changed) nextOutputs = result.outputs;
      }

      let historyChanged = false;
      let nextHistory = node.data.history;
      if (node.data.history) {
        nextHistory = await Promise.all(
          node.data.history.map(async (entry) => {
            const result = await mapOutputsRecord(entry.outputs, (key, item) =>
              transform(node, key, item),
            );
            if (!result.changed) return entry;
            historyChanged = true;
            return { ...entry, outputs: result.outputs };
          }),
        );
      }

      if (!nodeChanged && !historyChanged) return node;
      anyChanged = true;
      return {
        ...node,
        data: {
          ...node.data,
          ...(nextOutputs ? { outputs: nextOutputs } : {}),
          ...(nextHistory ? { history: nextHistory } : {}),
        },
      };
    }),
  );
  return anyChanged ? { ...content, nodes } : content;
}

function needsLoadMigration(content: CanvasContent): boolean {
  for (const node of content.nodes) {
    const check = (output: CanvasNodeOutputItem): boolean => {
      if (typeof output.url === "string" && output.url.startsWith("data:")) {
        return true;
      }
      if (canonicalOutputReference(output)) return false;
      if (typeof output.assetId === "string") return true;
      if (getOutputStorageRef(output)) return true;
      return false;
    };
    for (const output of Object.values(node.data.outputs ?? {})) {
      if (check(output)) return true;
    }
    for (const entry of node.data.history ?? []) {
      for (const output of Object.values(entry.outputs)) {
        if (check(output)) return true;
      }
    }
  }
  return false;
}

async function refreshVideoReferences(
  projectFiles: ProjectFileService,
  actor: LocalActor,
  content: CanvasContent,
  allowMissing: boolean,
): Promise<CanvasContent> {
  return mapDocumentOutputs(content, async (_node, _key, output) => {
    if (output.kind !== "video") return output;
    const assetId =
      output.assetId ??
      (typeof output.metadata?.assetId === "string"
        ? output.metadata.assetId
        : undefined);
    if (!assetId) return output;
    if (allowMissing && canonicalOutputReference(output)) return output;
    if (!PROJECT_FILE_ASSET_ID.test(assetId)) {
      throw new CanvasServiceError(
        "canvas_save_failed",
        "视频素材标识无效。",
        409,
      );
    }
    try {
      const receipt = await projectFiles.describe(actor, assetId);
      const meta = output.metadata ?? {};
      if (
        canonicalOutputReference(output) &&
        (receipt.relativePath !== meta.relativePath ||
          receipt.version !== meta.version)
      ) {
        throw new ProjectFileError(
          "file_conflict",
          "素材索引与布局不同，请恢复素材索引",
        );
      }
      if (
        receipt.assetId !== assetId ||
        receipt.bucket !== PROJECT_FILE_BUCKET ||
        receipt.objectPath !== `${actor.instanceId}/project-files/${assetId}`
      ) {
        throw new CanvasServiceError(
          "canvas_save_failed",
          "视频素材登记信息与画布引用不匹配。",
          409,
        );
      }
      return {
        ...output,
        assetId: receipt.assetId,
        metadata: {
          ...meta,
          isVideo: true,
          assetId: receipt.assetId,
          relativePath: receipt.relativePath,
          ...(receipt.version ? { version: receipt.version } : {}),
        },
      };
    } catch (error) {
      if (!allowMissing || !missingRegisteredFile(error)) throw error;
      return output;
    }
  });
}

async function extractFilesToStorage(
  blob: BlobStore,
  projectFiles: ProjectFileService,
  actor: LocalActor,
  projectId: string,
  canvasId: string,
  content: CanvasContent,
  previous?: CanvasContent,
  preserveCanonical = false,
): Promise<CanvasContent> {
  const previousOutputs = new Map<string, CanvasNodeOutputItem>();
  if (previous) {
    for (const node of previous.nodes) {
      for (const [key, item] of Object.entries(node.data.outputs ?? {})) {
        previousOutputs.set(`${node.id}:${key}`, item);
      }
    }
  }

  return mapDocumentOutputs(content, async (node, key, incoming) => {
    const prev = previousOutputs.get(`${node.id}:${key}`);
    const output: CanvasNodeOutputItem = prev
      ? {
          ...prev,
          ...incoming,
          metadata: {
            ...(prev.metadata ?? {}),
            ...(incoming.metadata ?? {}),
          },
        }
      : incoming;

    if (preserveCanonical && canonicalOutputReference(output)) {
      return output;
    }

    const storageRef = getOutputStorageRef(output);
    const assetId =
      output.assetId ??
      (typeof output.metadata?.assetId === "string"
        ? output.metadata.assetId
        : undefined);

    if (assetId) {
      return describeOutputProjectFile(
        projectFiles,
        actor,
        output,
        assetId,
        storageRef,
      );
    }

    if (storageRef) {
      return migrateLegacyOutputStorageRef(
        blob,
        projectFiles,
        actor,
        projectId,
        canvasId,
        output,
        storageRef,
      );
    }

    if (typeof output.url === "string" && output.url.startsWith("data:")) {
      const { buffer, mimeType } = parseDataURL(output.url);
      return writeOutputProjectFile(
        blob,
        projectFiles,
        actor,
        projectId,
        canvasId,
        output,
        buffer,
        mimeType,
      );
    }

    return output;
  });
}

async function migrateLegacyOutputStorageRef(
  blob: BlobStore,
  projectFiles: ProjectFileService,
  actor: LocalActor,
  projectId: string,
  canvasId: string,
  output: CanvasNodeOutputItem,
  storageRef: string,
): Promise<CanvasNodeOutputItem> {
  const { bucket, objectPath } = parseStorageRef(storageRef);
  const namespacePrefix = `${actor.instanceId}/project-files/`;
  if (
    bucket === PROJECT_FILE_BUCKET &&
    objectPath.startsWith(namespacePrefix)
  ) {
    const assetId = objectPath.slice(namespacePrefix.length);
    if (
      !PROJECT_FILE_ASSET_ID.test(assetId) ||
      objectPath !== `${namespacePrefix}${assetId}`
    ) {
      throw new CanvasServiceError(
        "canvas_save_failed",
        "项目素材引用无效，无法读取登记信息。",
        409,
      );
    }
    return describeOutputProjectFile(
      projectFiles,
      actor,
      output,
      assetId,
      storageRef,
    );
  }
  const bytes = await blob.bucket(bucket).download(objectPath);
  const mimeType = output.mimeType ?? "application/octet-stream";
  return writeOutputProjectFile(
    blob,
    projectFiles,
    actor,
    projectId,
    canvasId,
    output,
    Buffer.from(bytes),
    mimeType,
  );
}

async function describeOutputProjectFile(
  projectFiles: ProjectFileService,
  actor: LocalActor,
  output: CanvasNodeOutputItem,
  assetId: string,
  expectedStorageRef?: string,
): Promise<CanvasNodeOutputItem> {
  if (!PROJECT_FILE_ASSET_ID.test(assetId)) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "项目素材标识无效，无法读取登记信息。",
      409,
    );
  }
  const receipt = await projectFiles.describe(actor, assetId);
  const meta = output.metadata ?? {};
  if (
    canonicalOutputReference(output) &&
    (receipt.relativePath !== meta.relativePath ||
      receipt.version !== meta.version)
  ) {
    throw new ProjectFileError(
      "file_conflict",
      "素材索引与布局不同，请恢复素材索引",
    );
  }
  const objectPath = `${actor.instanceId}/project-files/${assetId}`;
  const storageRef = `${OSS_MARKER_PREFIX}${PROJECT_FILE_BUCKET}/${objectPath}`;
  if (
    receipt.assetId !== assetId ||
    receipt.bucket !== PROJECT_FILE_BUCKET ||
    receipt.objectPath !== objectPath ||
    (expectedStorageRef !== undefined && expectedStorageRef !== storageRef)
  ) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "项目素材登记信息与画布引用不匹配。",
      409,
    );
  }
  return {
    ...output,
    assetId: receipt.assetId,
    url: storageRef,
    metadata: {
      ...meta,
      assetId: receipt.assetId,
      relativePath: receipt.relativePath,
      ...(receipt.version ? { version: receipt.version } : {}),
      storageRef,
    },
  };
}

async function writeOutputProjectFile(
  blob: BlobStore,
  projectFiles: ProjectFileService,
  actor: LocalActor,
  projectId: string,
  canvasId: string,
  output: CanvasNodeOutputItem,
  bytes: Uint8Array,
  mimeType: string,
): Promise<CanvasNodeOutputItem> {
  const assetId = randomUUID();
  const relativePath = `canvas-${assetId}.${mimeToExt(mimeType)}`;
  const writeFingerprint = createHash("sha256").update(bytes).digest("hex");
  const receipt = await projectFiles.prepareWrite(actor, {
    target: { kind: "canvas", projectId, canvasId },
    assetId,
    relativePath,
    mimeType,
    writeFingerprint,
  });
  if (receipt.assetId !== assetId || receipt.relativePath !== relativePath) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "项目素材登记结果不匹配。",
      409,
    );
  }
  await blob.bucket(receipt.bucket).upload(receipt.objectPath, bytes, {
    contentType: mimeType,
    upsert: true,
  });
  const verified = await projectFiles.read(actor, receipt.assetId, {
    maxBytes: bytes.byteLength + 1,
  });
  if (
    createHash("sha256").update(verified).digest("hex") !== writeFingerprint
  ) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "项目素材校验失败，画布未保存。",
      409,
    );
  }
  const storageRef = `${OSS_MARKER_PREFIX}${receipt.bucket}/${receipt.objectPath}`;
  return {
    ...output,
    assetId: receipt.assetId,
    mimeType,
    url: storageRef,
    metadata: {
      ...(output.metadata ?? {}),
      assetId: receipt.assetId,
      relativePath: receipt.relativePath,
      ...(receipt.version ? { version: receipt.version } : {}),
      storageRef,
    },
  };
}

function parseStorageRef(storageRef: string) {
  const ref = storageRef.slice(OSS_MARKER_PREFIX.length);
  const slashIdx = ref.indexOf("/");
  if (slashIdx < 1 || slashIdx === ref.length - 1) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "素材引用无效，无法迁移到项目文件。",
      409,
    );
  }
  return {
    bucket: ref.slice(0, slashIdx),
    objectPath: ref.slice(slashIdx + 1),
  };
}

async function resolveFilesFromStorage(
  blob: BlobStore,
  projectFiles: ProjectFileService,
  actor: LocalActor,
  content: CanvasContent,
): Promise<CanvasContent> {
  const describeCache = new Map<
    string,
    Promise<Awaited<ReturnType<ProjectFileService["describe"]>>>
  >();
  const describeAsset = (assetId: string) => {
    let pending = describeCache.get(assetId);
    if (!pending) {
      pending = projectFiles.describe(actor, assetId);
      describeCache.set(assetId, pending);
    }
    return pending;
  };

  async function matches(output: CanvasNodeOutputItem): Promise<boolean> {
    if (!canonicalOutputReference(output)) return true;
    const meta = output.metadata ?? {};
    const assetId = String(meta.assetId);
    if (!PROJECT_FILE_ASSET_ID.test(assetId)) return false;
    const storageRef = getOutputStorageRef(output);
    try {
      const receipt = await describeAsset(assetId);
      return (
        receipt.assetId === assetId &&
        receipt.bucket === PROJECT_FILE_BUCKET &&
        receipt.objectPath === `${actor.instanceId}/project-files/${assetId}` &&
        (storageRef === undefined ||
          storageRef ===
            `${OSS_MARKER_PREFIX}${PROJECT_FILE_BUCKET}/${receipt.objectPath}`) &&
        receipt.relativePath === meta.relativePath &&
        receipt.version === meta.version
      );
    } catch (error) {
      if (missingRegisteredFile(error)) return false;
      throw error;
    }
  }

  return mapDocumentOutputs(content, async (_node, _key, output) => {
    if (!(await matches(output))) {
      const { url: _url, ...rest } = output;
      return {
        ...rest,
        metadata: {
          ...(output.metadata ?? {}),
          assetError: "请恢复素材索引",
        },
      };
    }
    const storageRef = getOutputStorageRef(output);
    if (!storageRef) return output;
    const { bucket, objectPath } = parseStorageRef(storageRef);
    const resolvedUrl = await blob.bucket(bucket).resolveUrl(objectPath);
    return {
      ...output,
      url: resolvedUrl,
      metadata: {
        ...(output.metadata ?? {}),
        storageRef,
      },
    };
  });
}

function parseDataURL(dataURL: string): { buffer: Buffer; mimeType: string } {
  const match = dataURL.match(/^data:([^;]+);base64,(.+)$/s);
  if (
    !match ||
    !match[1] ||
    !match[2] ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(
      match[2],
    )
  ) {
    throw new CanvasServiceError(
      "canvas_save_failed",
      "素材内容无效，请重新添加素材。",
      400,
    );
  }
  return { mimeType: match[1], buffer: Buffer.from(match[2], "base64") };
}

function mimeToExt(mimeType: string): string {
  switch (mimeType) {
    case "image/png":
      return "png";
    case "image/jpeg":
      return "jpg";
    case "image/webp":
      return "webp";
    case "image/svg+xml":
      return "svg";
    case "image/gif":
      return "gif";
    default:
      return "bin";
  }
}
