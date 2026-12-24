import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { create as tarCreate } from "tar";

const SCRATCH_ROOT = join(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../../.."),
  ".scratch",
);

/**
 * 测试夹具：用真实 tar 库生成 TAR / TAR.GZ 字节。
 * 所有条目先写到临时根目录内部；带 `..` 的测试条目仍限制在该根目录内。
 */
export async function tarArchiveOf(
  files: Record<string, string | Uint8Array>,
  options: { gzip?: boolean } = {},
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
      },
      Object.keys(files),
    );
    const chunks: Buffer[] = [];
    const reader = stream.getReader();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
      }
    } finally {
      reader.releaseLock();
    }
    return Buffer.concat(chunks);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** 读取预置的真实 RAR 压缩包夹具（内容为仓库自有测试文件）。 */
export function rarFixture(
  name:
    | "plugin-bundle.rar"
    | "plugin-bundle-rar4.rar"
    | "skills.rar"
    | "traversal.rar"
    | "budget.rar"
    | "encrypted.rar",
): Buffer {
  return readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "fixtures", name),
  );
}
