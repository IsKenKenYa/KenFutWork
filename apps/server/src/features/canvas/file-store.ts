import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type CanvasContent,
  type CanvasEdge,
  type CanvasNode,
  type CanvasStorageDriver,
  canvasContentSchema,
  createEmptyCanvasDocument,
} from "@kenfutwork/shared";

export type CanvasFileEntry = {
  canvasId: string;
  title: string;
  revision: string;
  updatedAt: string;
};

/**
 * 画布工作区存储驱动接口缝：默认实现为 `local-folder`，
 * 供未来独立 SaaS 分支替换存储后端而无需改动业务服务。
 */
export interface CanvasWorkspaceStorageDriver {
  readonly kind: CanvasStorageDriver;
  listCanvasFiles(projectRoot: string): Promise<CanvasFileEntry[]>;
  createFileStore(options: {
    projectRoot: string;
    beforePublish?: () => Promise<void>;
  }): CanvasFileStore;
}

export type CanvasFileSnapshot = { content: CanvasContent; revision: string };
export type CanvasFileAppend = {
  nodes?: readonly CanvasNode[] | undefined;
  edges?: readonly CanvasEdge[] | undefined;
};
export type CanvasFileStore = {
  /** 元数据变更与内容写入共用锁；CAS通过后才提交索引变更。 */
  mutateIndex<T>(
    canvasId: string,
    expectedRevision: string,
    mutation: () => Promise<T>,
  ): Promise<T>;
  appendLatest(
    canvasId: string,
    input: CanvasFileAppend,
  ): Promise<CanvasFileSnapshot>;
  read(canvasId: string): Promise<CanvasFileSnapshot | null>;
  save(
    canvasId: string,
    content: CanvasContent,
    expectedRevision: string | null,
  ): Promise<CanvasFileSnapshot>;
  append(
    canvasId: string,
    input: CanvasFileAppend,
    expectedRevision: string | null,
  ): Promise<CanvasFileSnapshot>;
  update(
    canvasId: string,
    content: CanvasContent,
    expectedRevision: string,
    beforePublish: () => Promise<void>,
  ): Promise<CanvasFileSnapshot>;
};
export class CanvasFileStoreError extends Error {
  constructor(
    readonly code: "invalid_path" | "revision_conflict" | "invalid_content",
    message: string,
    readonly statusCode = code === "revision_conflict" ? 409 : 400,
  ) {
    super(message);
  }
}

const locks = new Map<string, Promise<unknown>>();
// 局部内存上限常量（非治理项）：按文件路径与 SHA-256 版本缓存已校验的画布快照，跳过重复 JSON 解析与 Zod 校验。
const SNAPSHOT_CACHE_MAX_ENTRIES = 64;
const snapshotCache = new Map<
  string,
  { revision: string; snapshot: CanvasFileSnapshot }
>();

function getCachedSnapshot(
  path: string,
  revision: string,
): CanvasFileSnapshot | null {
  const entry = snapshotCache.get(path);
  if (!entry || entry.revision !== revision) return null;
  // 刷新最近访问顺序，维持有界 LRU。
  snapshotCache.delete(path);
  snapshotCache.set(path, entry);
  return structuredClone(entry.snapshot);
}

function putCachedSnapshot(path: string, snapshot: CanvasFileSnapshot): void {
  snapshotCache.delete(path);
  snapshotCache.set(path, {
    revision: snapshot.revision,
    snapshot: structuredClone(snapshot),
  });
  while (snapshotCache.size > SNAPSHOT_CACHE_MAX_ENTRIES) {
    const oldest = snapshotCache.keys().next().value;
    if (oldest === undefined) break;
    snapshotCache.delete(oldest);
  }
}
const missing = (error: unknown) =>
  (error as NodeJS.ErrnoException).code === "ENOENT";
const hash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const invalidPath = () =>
  new CanvasFileStoreError(
    "invalid_path",
    "画布文件路径不可用，请重新关联项目目录。",
  );
export const invalidCanvasContent = () =>
  new CanvasFileStoreError(
    "invalid_content",
    "画布格式无法识别，请保留原文件并检查版本。",
  );
const conflict = () =>
  new CanvasFileStoreError(
    "revision_conflict",
    "画布文件已改变，请重新加载后保存。",
  );

export function canvasContentPath(
  projectRoot: string,
  canvasId: string,
): string {
  if (!isAbsolute(projectRoot) || !CANVAS_ID_PATTERN.test(canvasId))
    throw invalidPath();
  return join(projectRoot, ".kenfutwork", "canvases", `${canvasId}.json`);
}

const CANVAS_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;

/**
 * 扫描本地项目 `.kenfutwork/canvases/*.json`，容错跳过符号链接、非常规文件、
 * 非法文件名及损坏内容；目录不存在时返回空数组，路径为符号链接时显式拒绝。
 */
export async function listCanvasFiles(
  projectRoot: string,
): Promise<CanvasFileEntry[]> {
  if (!isAbsolute(projectRoot)) throw invalidPath();
  try {
    const rootStat = await lstat(projectRoot);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      throw invalidPath();
    }
  } catch (error) {
    if (missing(error)) return [];
    throw error;
  }
  const root = await checkedRoot(projectRoot, false);
  if (!root) return [];
  const canvasesDir = join(root, ".kenfutwork", "canvases");
  const entries = await readdir(canvasesDir, { withFileTypes: true });
  const results: CanvasFileEntry[] = [];
  for (const entry of entries) {
    if (!entry.name.endsWith(".json")) continue;
    const canvasId = entry.name.slice(0, -".json".length);
    if (!CANVAS_ID_PATTERN.test(canvasId)) continue;
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const filePath = join(canvasesDir, entry.name);
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const fileStat = await file.stat();
      if (!fileStat.isFile()) continue;
      const bytes = await file.readFile();
      const revision = hash(bytes);
      const parsed = canvasContentSchema.parse(
        JSON.parse(bytes.toString("utf8")),
      );
      // 跳过复制改名后内部 id 与文件名不一致的文档，避免误指向原画布。
      if (parsed.id !== undefined && parsed.id !== canvasId) continue;
      results.push({
        canvasId,
        title: parsed.title?.trim() || canvasId,
        revision,
        updatedAt: fileStat.mtime.toISOString(),
      });
    } catch {
      // 容错跳过单个损坏、被替换或并发移除的文件，不阻断整个目录扫描。
    } finally {
      await file?.close();
    }
  }
  results.sort(
    (a, b) =>
      b.updatedAt.localeCompare(a.updatedAt) ||
      a.canvasId.localeCompare(b.canvasId),
  );
  return results;
}

async function directory(path: string, create: boolean): Promise<boolean> {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw invalidPath();
    return true;
  } catch (error) {
    if (!missing(error)) throw error;
    if (!create) return false;
    try {
      await mkdir(path);
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST")
        throw mkdirError;
    }
    return directory(path, false);
  }
}

async function checkedRoot(
  projectRoot: string,
  create: boolean,
): Promise<string | null> {
  if (!(await directory(projectRoot, false))) throw invalidPath();
  const root = await realpath(projectRoot);
  const managed = join(root, ".kenfutwork");
  if (!(await directory(managed, create))) return null;
  const canvases = join(managed, "canvases");
  return (await directory(canvases, create)) ? root : null;
}

async function readPath(path: string): Promise<CanvasFileSnapshot | null> {
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    if (!(await file.stat()).isFile()) throw invalidPath();
    const bytes = await file.readFile();
    const revision = hash(bytes);
    const cached = getCachedSnapshot(path, revision);
    if (cached) return cached;
    try {
      const snapshot: CanvasFileSnapshot = {
        content: canvasContentSchema.parse(JSON.parse(bytes.toString("utf8"))),
        revision,
      };
      putCachedSnapshot(path, snapshot);
      return snapshot;
    } catch {
      throw invalidCanvasContent();
    }
  } catch (error) {
    if (missing(error)) return null;
    if ((error as NodeJS.ErrnoException).code === "ELOOP") throw invalidPath();
    throw error;
  } finally {
    await file?.close();
  }
}

/** 文件内容为权威；调用方在beforePublish检查画布仍存在且当前调用仍获授权。 */
export function createCanvasFileStore(options: {
  projectRoot: string;
  beforePublish?: () => Promise<void>;
}): CanvasFileStore {
  const read = async (canvasId: string) => {
    canvasContentPath(options.projectRoot, canvasId);
    const root = await checkedRoot(options.projectRoot, false);
    return root ? readPath(canvasContentPath(root, canvasId)) : null;
  };
  const publish = async (
    canvasId: string,
    expectedRevision: string | null | "latest",
    change: (previous: CanvasFileSnapshot | null) => CanvasContent,
    publication: {
      beforePublish?: () => Promise<void>;
      preserveUnchanged?: boolean;
    } = {},
  ) => {
    canvasContentPath(options.projectRoot, canvasId);
    const root = await realpath(options.projectRoot);
    const path = canvasContentPath(root, canvasId);
    const previousLock = locks.get(path) ?? Promise.resolve();
    const operation = previousLock
      .catch(() => {})
      .then(async () => {
        await options.beforePublish?.();
        if ((await checkedRoot(options.projectRoot, true)) !== root)
          throw invalidPath();
        const previous = await readPath(path);
        const revision =
          expectedRevision === "latest"
            ? (previous?.revision ?? null)
            : expectedRevision;
        if (expectedRevision === "latest" && !previous) throw conflict();
        if ((previous?.revision ?? null) !== revision) throw conflict();
        const content = canvasContentSchema.parse(change(previous));
        if (
          publication.preserveUnchanged &&
          previous &&
          isDeepStrictEqual(previous.content, content)
        )
          return previous;
        // 显式保存即新提交；私有身份留在文件中，使字节SHA不复用旧CAS令牌。
        const bytes = Buffer.from(
          JSON.stringify({ ...content, _kenfutworkCommit: randomUUID() }),
        );
        const result = { content, revision: hash(bytes) };
        const temporary = join(
          root,
          ".kenfutwork",
          "canvases",
          `.${canvasId}.${randomUUID()}.tmp`,
        );
        try {
          const file = await open(
            temporary,
            constants.O_WRONLY |
              constants.O_CREAT |
              constants.O_EXCL |
              constants.O_NOFOLLOW,
            0o600,
          );
          try {
            await file.writeFile(bytes);
            await file.sync();
          } finally {
            await file.close();
          }
          await options.beforePublish?.();
          if ((await checkedRoot(options.projectRoot, false)) !== root)
            throw invalidPath();
          if (((await readPath(path))?.revision ?? null) !== revision)
            throw conflict();
          await publication.beforePublish?.();
          if ((await checkedRoot(options.projectRoot, false)) !== root)
            throw invalidPath();
          if (((await readPath(path))?.revision ?? null) !== revision)
            throw conflict();
          if (revision === null) {
            // link发布不覆盖已存在文件，关掉create的外部并发窗口。
            try {
              await link(temporary, path);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "EEXIST")
                throw conflict();
              throw error;
            }
          } else await rename(temporary, path);
          putCachedSnapshot(path, result);
          return result;
        } finally {
          // link/rename决定发布结果；临时清理失败保留副本，不改写成功回执或原始拒绝。
          await unlink(temporary).catch(() => {});
        }
      });
    locks.set(path, operation);
    try {
      return await operation;
    } finally {
      if (locks.get(path) === operation) locks.delete(path);
    }
  };
  return {
    async mutateIndex(canvasId, expectedRevision, mutation) {
      canvasContentPath(options.projectRoot, canvasId);
      const root = await realpath(options.projectRoot);
      const path = canvasContentPath(root, canvasId);
      const previousLock = locks.get(path) ?? Promise.resolve();
      const operation = previousLock
        .catch(() => {})
        .then(async () => {
          await options.beforePublish?.();
          if ((await checkedRoot(options.projectRoot, false)) !== root)
            throw invalidPath();
          if ((await readPath(path))?.revision !== expectedRevision)
            throw conflict();
          return mutation();
        });
      locks.set(path, operation);
      try {
        return await operation;
      } finally {
        if (locks.get(path) === operation) locks.delete(path);
      }
    },
    read,
    save: (canvasId, content, expectedRevision) =>
      publish(canvasId, expectedRevision, () => content),
    appendLatest: (canvasId, input) =>
      publish(
        canvasId,
        "latest",
        (previous) => {
          if (!previous) throw conflict();
          return mergeAppend(previous.content, input);
        },
        { preserveUnchanged: true },
      ),
    append: (canvasId, input, expectedRevision) =>
      publish(
        canvasId,
        expectedRevision,
        (previous) =>
          mergeAppend(
            previous?.content ?? createEmptyCanvasDocument({ id: canvasId }),
            input,
          ),
        { preserveUnchanged: true },
      ),
    update: (canvasId, content, expectedRevision, beforePublish) =>
      publish(canvasId, expectedRevision, () => content, { beforePublish }),
  };
}

function mergeAppend(
  content: CanvasContent,
  input: CanvasFileAppend,
): CanvasContent {
  const nodes = [...content.nodes];
  for (const node of input.nodes ?? []) {
    const previous = nodes.find((entry) => entry.id === node.id);
    if (previous) {
      const published = (
        previous.data.params as Record<string, unknown> | undefined
      )?.generationFingerprint;
      const incoming = (node.data.params as Record<string, unknown> | undefined)
        ?.generationFingerprint;
      if (
        !(typeof published === "string" && published === incoming) &&
        !isDeepStrictEqual(previous, node)
      ) {
        throw conflict();
      }
    } else {
      nodes.push(node);
    }
  }
  const edges = [...content.edges];
  for (const edge of input.edges ?? []) {
    const previous = edges.find((entry) => entry.id === edge.id);
    if (previous) {
      if (!isDeepStrictEqual(previous, edge)) throw conflict();
    } else {
      edges.push(edge);
    }
  }
  return {
    ...content,
    nodes,
    edges,
  };
}

export const localFolderCanvasStorageDriver: CanvasWorkspaceStorageDriver = {
  kind: "local-folder",
  listCanvasFiles,
  createFileStore: createCanvasFileStore,
};
