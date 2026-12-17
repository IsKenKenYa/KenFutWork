import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  unlink,
} from "node:fs/promises";
import { extname, isAbsolute, join, sep } from "node:path";
import {
  AGENT_GOVERNANCE_DEFAULTS,
  type CanvasNodeAssetSummary,
  resolveGovernanceEnvOverrides,
} from "@kenfutwork/shared";
import { z } from "zod";
import { CanvasFileStoreError } from "./file-store.js";

const SAFE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/u;
const SAFE_ASSET_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u;

const nodeAssetIndexEntrySchema = z.object({
  assetName: z.string().min(1),
  nodeId: z.string().min(1),
  mimeType: z.string().min(1),
  sizeBytes: z.number().int().nonnegative(),
  createdAt: z.string().min(1),
  historyId: z.string().min(1).optional(),
});

const nodeAssetIndexSchema = z.array(nodeAssetIndexEntrySchema);
type NodeAssetIndexEntry = z.infer<typeof nodeAssetIndexEntrySchema>;

const nodeAssetLocks = new Map<string, Promise<unknown>>();

function invalidAssetPath(
  message = "节点资产路径不可用。",
): CanvasFileStoreError {
  return new CanvasFileStoreError("invalid_path", message);
}

function validateId(id: string, label: string): void {
  if (!SAFE_ID_PATTERN.test(id)) {
    throw invalidAssetPath(`${label} 标识无效。`);
  }
}

function validateAssetName(assetName: string): void {
  if (
    !SAFE_ASSET_NAME_PATTERN.test(assetName) ||
    assetName.includes("..") ||
    assetName === "index.json"
  ) {
    throw invalidAssetPath("节点资产文件名无效。");
  }
}

const EXTENSION_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".glb": "model/gltf-binary",
};

function mimeFromFilename(assetName: string): string {
  const ext = extname(assetName).toLowerCase();
  return EXTENSION_MIME_MAP[ext] ?? "application/octet-stream";
}

function extensionFromMime(mimeType: string): string {
  const normalized = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  switch (normalized) {
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    case "image/webp":
      return ".webp";
    case "image/gif":
      return ".gif";
    case "image/svg+xml":
      return ".svg";
    case "video/mp4":
      return ".mp4";
    case "video/webm":
      return ".webm";
    case "audio/mpeg":
      return ".mp3";
    case "audio/wav":
      return ".wav";
    case "audio/ogg":
      return ".ogg";
    case "audio/flac":
      return ".flac";
    case "model/gltf-binary":
      return ".glb";
    default:
      return ".bin";
  }
}

function sanitizeBaseFilename(
  filename: string | undefined,
  mimeType: string,
): string {
  const ext =
    (filename ? extname(filename).toLowerCase() : "") ||
    extensionFromMime(mimeType);
  const safeExt = /^\.[a-z0-9]{1,10}$/u.test(ext)
    ? ext
    : extensionFromMime(mimeType);
  const rawStem = filename
    ? filename.slice(0, filename.length - extname(filename).length)
    : "asset";
  const safeStem =
    rawStem
      .replace(/[^A-Za-z0-9_-]+/gu, "-")
      .replace(/^-+|-+$/gu, "")
      .slice(0, 64) || "asset";
  return `${safeStem}-${randomUUID().slice(0, 8)}${safeExt}`;
}

export function canvasNodeAssetsDir(
  projectRoot: string,
  canvasId: string,
  nodeId: string,
): string {
  if (!isAbsolute(projectRoot)) throw invalidAssetPath();
  validateId(canvasId, "画布");
  validateId(nodeId, "节点");
  return join(
    projectRoot,
    ".kenfutwork",
    "canvases",
    `${canvasId}.assets`,
    nodeId,
  );
}

async function ensureSafeDirectory(
  path: string,
  create: boolean,
): Promise<boolean> {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) throw invalidAssetPath();
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    if (!create) return false;
    try {
      await mkdir(path);
    } catch (mkdirError) {
      if ((mkdirError as NodeJS.ErrnoException).code !== "EEXIST") {
        throw mkdirError;
      }
    }
    return ensureSafeDirectory(path, false);
  }
}

async function resolveNodeAssetDirectory(
  projectRoot: string,
  canvasId: string,
  nodeId: string,
  create: boolean,
): Promise<string | null> {
  validateId(canvasId, "画布");
  validateId(nodeId, "节点");
  if (!(await ensureSafeDirectory(projectRoot, false))) {
    throw invalidAssetPath();
  }
  const canonicalRoot = await realpath(projectRoot);
  const segments = [".kenfutwork", "canvases", `${canvasId}.assets`, nodeId];
  let cursor = canonicalRoot;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    if (!(await ensureSafeDirectory(cursor, create))) {
      return null;
    }
  }
  const canonicalTarget = await realpath(cursor);
  if (!canonicalTarget.startsWith(`${canonicalRoot}${sep}`)) {
    throw invalidAssetPath();
  }
  return canonicalTarget;
}

async function readIndexFile(dir: string): Promise<NodeAssetIndexEntry[]> {
  const indexPath = join(dir, "index.json");
  try {
    const info = await lstat(indexPath);
    if (info.isSymbolicLink() || !info.isFile()) throw invalidAssetPath();
    const raw = await readFile(indexPath, "utf8");
    return nodeAssetIndexSchema.parse(JSON.parse(raw));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function writeIndexFile(
  dir: string,
  entries: NodeAssetIndexEntry[],
): Promise<void> {
  const indexPath = join(dir, "index.json");
  const tempIndexPath = join(dir, `.index.${randomUUID()}.tmp`);
  const indexHandle = await open(
    tempIndexPath,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await indexHandle.writeFile(Buffer.from(JSON.stringify(entries, null, 2)));
    await indexHandle.sync();
  } finally {
    await indexHandle.close();
  }
  try {
    await rename(tempIndexPath, indexPath);
  } finally {
    await unlink(tempIndexPath).catch(() => undefined);
  }
}

function toSummary(
  canvasId: string,
  entry: NodeAssetIndexEntry,
): CanvasNodeAssetSummary {
  return {
    assetName: entry.assetName,
    nodeId: entry.nodeId,
    mimeType: entry.mimeType,
    sizeBytes: entry.sizeBytes,
    createdAt: entry.createdAt,
    url: `/api/canvases/${canvasId}/nodes/${entry.nodeId}/assets/${entry.assetName}`,
    ...(entry.historyId ? { historyId: entry.historyId } : {}),
  };
}

export interface CanvasNodeAssetStore {
  listAssets(
    canvasId: string,
    nodeId: string,
  ): Promise<CanvasNodeAssetSummary[]>;
  saveAsset(
    canvasId: string,
    nodeId: string,
    input: {
      bytes: Uint8Array;
      mimeType: string;
      filename?: string | undefined;
      historyId?: string | undefined;
    },
  ): Promise<CanvasNodeAssetSummary>;
  readAsset(
    canvasId: string,
    nodeId: string,
    assetName: string,
  ): Promise<{
    assetName: string;
    mimeType: string;
    sizeBytes: number;
    bytes: Uint8Array;
  } | null>;
  deleteAsset(
    canvasId: string,
    nodeId: string,
    assetName: string,
  ): Promise<boolean>;
}

/**
 * 节点级资产文件存储（`<projectRoot>/.kenfutwork/canvases/<canvasId>.assets/<nodeId>/`）。
 */
export function createCanvasNodeAssetStore(options: {
  projectRoot: string;
  maxAssetBytes?: number | undefined;
}): CanvasNodeAssetStore {
  const withNodeLock = async <T>(
    canvasId: string,
    nodeId: string,
    operation: () => Promise<T>,
  ): Promise<T> => {
    const key = `${options.projectRoot}:${canvasId}:${nodeId}`;
    const prev = nodeAssetLocks.get(key) ?? Promise.resolve();
    const task = prev.catch(() => undefined).then(operation);
    nodeAssetLocks.set(key, task);
    try {
      return await task;
    } finally {
      if (nodeAssetLocks.get(key) === task) {
        nodeAssetLocks.delete(key);
      }
    }
  };

  return {
    async listAssets(canvasId, nodeId) {
      const dir = await resolveNodeAssetDirectory(
        options.projectRoot,
        canvasId,
        nodeId,
        false,
      );
      if (!dir) return [];
      const entries = await readIndexFile(dir);
      return entries.map((entry) => toSummary(canvasId, entry));
    },

    async saveAsset(canvasId, nodeId, input) {
      if (input.bytes.byteLength === 0) {
        throw new CanvasFileStoreError(
          "invalid_content",
          "节点资产内容不能为空。",
        );
      }
      const maxAssetBytes =
        options.maxAssetBytes ??
        resolveGovernanceEnvOverrides(process.env).canvasNodeAssetMaxBytes ??
        AGENT_GOVERNANCE_DEFAULTS.canvasNodeAssetMaxBytes;
      if (input.bytes.byteLength > maxAssetBytes) {
        const limitLabel =
          maxAssetBytes >= 1024 * 1024
            ? `${Math.round((maxAssetBytes / 1024 / 1024) * 100) / 100} MiB`
            : `${maxAssetBytes} B`;
        throw new CanvasFileStoreError(
          "invalid_content",
          `节点资产超过单文件上限（${limitLabel}）。`,
        );
      }
      return withNodeLock(canvasId, nodeId, async () => {
        const dir = await resolveNodeAssetDirectory(
          options.projectRoot,
          canvasId,
          nodeId,
          true,
        );
        if (!dir) throw invalidAssetPath();

        const assetName = sanitizeBaseFilename(input.filename, input.mimeType);
        validateAssetName(assetName);
        const targetPath = join(dir, assetName);
        const tempPath = join(dir, `.${assetName}.${randomUUID()}.tmp`);

        const handle = await open(
          tempPath,
          constants.O_WRONLY |
            constants.O_CREAT |
            constants.O_EXCL |
            constants.O_NOFOLLOW,
          0o600,
        );
        try {
          await handle.writeFile(input.bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }

        try {
          await link(tempPath, targetPath);
        } finally {
          await unlink(tempPath).catch(() => undefined);
        }

        const entry: NodeAssetIndexEntry = {
          assetName,
          nodeId,
          mimeType: input.mimeType,
          sizeBytes: input.bytes.byteLength,
          createdAt: new Date().toISOString(),
          ...(input.historyId ? { historyId: input.historyId } : {}),
        };
        const current = await readIndexFile(dir);
        const nextIndex = [entry, ...current];
        await writeIndexFile(dir, nextIndex);

        return toSummary(canvasId, entry);
      });
    },

    async deleteAsset(canvasId, nodeId, assetName) {
      validateAssetName(assetName);
      return withNodeLock(canvasId, nodeId, async () => {
        const dir = await resolveNodeAssetDirectory(
          options.projectRoot,
          canvasId,
          nodeId,
          false,
        );
        if (!dir) return false;
        const targetPath = join(dir, assetName);
        let removedFile = false;
        try {
          const info = await lstat(targetPath);
          if (info.isSymbolicLink() || !info.isFile()) {
            throw invalidAssetPath();
          }
          await unlink(targetPath);
          removedFile = true;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            if ((error as NodeJS.ErrnoException).code === "ELOOP") {
              throw invalidAssetPath();
            }
            throw error;
          }
        }
        const current = await readIndexFile(dir);
        const nextIndex = current.filter(
          (entry) => entry.assetName !== assetName,
        );
        const removedFromIndex = nextIndex.length !== current.length;
        if (removedFromIndex) {
          await writeIndexFile(dir, nextIndex);
        }
        return removedFile || removedFromIndex;
      });
    },

    async readAsset(canvasId, nodeId, assetName) {
      validateAssetName(assetName);
      const dir = await resolveNodeAssetDirectory(
        options.projectRoot,
        canvasId,
        nodeId,
        false,
      );
      if (!dir) return null;
      const targetPath = join(dir, assetName);
      let file: Awaited<ReturnType<typeof open>> | undefined;
      try {
        file = await open(
          targetPath,
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        const info = await file.stat();
        if (!info.isFile()) throw invalidAssetPath();
        const bytes = await file.readFile();
        const entries = await readIndexFile(dir);
        const meta = entries.find((entry) => entry.assetName === assetName);
        return {
          assetName,
          mimeType: meta?.mimeType ?? mimeFromFilename(assetName),
          sizeBytes: bytes.byteLength,
          bytes,
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        if ((error as NodeJS.ErrnoException).code === "ELOOP") {
          throw invalidAssetPath();
        }
        throw error;
      } finally {
        await file?.close();
      }
    },
  };
}
