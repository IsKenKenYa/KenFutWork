import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { create as tarCreate } from "tar";

const SCRATCH_ROOT = join(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../../.."),
  ".scratch",
);

/**
 * 测试夹具：用真实 tar 库生成 TAR / TAR.GZ / TAR.BR / TAR.ZST 字节。
 * 所有条目先写到临时根目录内部；带 `..` 的测试条目仍限制在该根目录内。
 */
export async function tarArchiveOf(
  files: Record<string, string | Uint8Array>,
  options: { gzip?: boolean; brotli?: boolean; zstd?: boolean } = {},
): Promise<Buffer> {
  mkdirSync(SCRATCH_ROOT, { recursive: true });
  const root = mkdtempSync(join(SCRATCH_ROOT, "tar-fixture-"));
  const work = join(root, "work");
  try {
    mkdirSync(work, { recursive: true });
    for (const [filePath, content] of Object.entries(files)) {
      const target = resolve(work, ...filePath.split("/"));
      if (target !== root && !target.startsWith(`${root}${sep}`)) {
        throw new Error(`测试条目越出临时根目录：${filePath}`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, content);
    }
    const stream = tarCreate(
      {
        cwd: work,
        portable: true,
        preservePaths: true,
        ...(options.gzip ? { gzip: true } : {}),
        ...(options.brotli ? { brotli: true } : {}),
        ...(options.zstd ? { zstd: true } : {}),
      },
      Object.keys(files),
    );
    const chunks: Buffer[] = [];
    await new Promise<void>((resolveDone, reject) => {
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => resolveDone());
      stream.on("error", reject);
    });
    return Buffer.concat(chunks);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
