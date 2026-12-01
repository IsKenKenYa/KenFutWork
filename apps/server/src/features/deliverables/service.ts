import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import type {
  DeliverableMetadata,
  DeliverablesService,
  PresentDeliverableInput,
} from "./types.js";

const DELIVERABLE_MIME_MAP: Record<string, string> = {
  ".md": "text/markdown; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".ts": "text/typescript; charset=utf-8",
  ".tsx": "text/tsx; charset=utf-8",
  ".jsx": "text/jsx; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sql": "application/sql; charset=utf-8",
  ".yaml": "application/yaml; charset=utf-8",
  ".yml": "application/yaml; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".patch": "text/x-diff; charset=utf-8",
  ".diff": "text/x-diff; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

function detectDeliverableMimeType(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return DELIVERABLE_MIME_MAP[ext] ?? "application/octet-stream";
}

async function computeSha256Prefix(
  handle: FileHandle,
  signal?: AbortSignal | undefined,
): Promise<string> {
  signal?.throwIfAborted();
  const hash = createHash("sha256");
  const stream = handle.createReadStream({ autoClose: false });
  return new Promise<string>((resolve, reject) => {
    const onAbort = () => {
      stream.destroy();
      reject(signal?.reason ?? new Error("计算交付物摘要已取消。"));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
    stream.on("data", (chunk) => {
      hash.update(chunk);
    });
    stream.on("error", (error) => {
      signal?.removeEventListener("abort", onAbort);
      reject(error);
    });
    stream.on("end", () => {
      signal?.removeEventListener("abort", onAbort);
      resolve(hash.digest("hex").slice(0, 16));
    });
  });
}

/** 创建交付物呈现服务：依托 Task `scopeHandle` 校验文件边界并提取真实元信息。 */
export function createDeliverablesService(): DeliverablesService {
  return {
    async presentDeliverable(
      scopeHandle: ExecutionScopeHandle | undefined,
      input: PresentDeliverableInput,
      signal?: AbortSignal | undefined,
    ): Promise<DeliverableMetadata> {
      const rawPath = input.filePath.trim();
      if (!rawPath) {
        throw new Error("交付物 file_path 不能为空。");
      }
      if (!scopeHandle) {
        throw new Error(
          "交付物呈交必须绑定有效的 Task 执行作用域（scopeHandle）。",
        );
      }
      signal?.throwIfAborted();
      const resolvedPath = await scopeHandle.resolvePath(rawPath, "read");
      signal?.throwIfAborted();

      let handle: FileHandle;
      try {
        handle = await open(resolvedPath, "r");
      } catch (error) {
        if (
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "ENOENT"
        ) {
          throw new Error(`找不到要呈交的交付物文件：${rawPath}`);
        }
        throw error;
      }

      try {
        const fileInfo = await handle.stat();
        if (!fileInfo.isFile()) {
          throw new Error(`交付物路径必须是普通文件，不能是目录：${rawPath}`);
        }
        if ((await scopeHandle.resolvePath(rawPath, "read")) !== resolvedPath) {
          throw new Error(`交付物路径校验失败：${rawPath}`);
        }

        const sha256Prefix = await computeSha256Prefix(handle, signal);
        const fileName = basename(resolvedPath);
        const extension = extname(resolvedPath).toLowerCase();
        const title = input.title?.trim() || fileName;
        const summary = input.summary?.trim();

        return {
          kind: "deliverable",
          filePath: resolvedPath,
          fileName,
          title,
          ...(summary ? { summary } : {}),
          sizeBytes: fileInfo.size,
          mimeType: detectDeliverableMimeType(resolvedPath),
          sha256Prefix,
          extension,
          presentedAt: new Date().toISOString(),
        };
      } finally {
        await handle.close().catch(() => undefined);
      }
    },
  };
}
