import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { resolveInsideRoot } from "../../utils/inside-root.js";
import { readBinary } from "../code-tools/file-media.js";
import type { ExecutionScopeHandle } from "../execution/scope-service.js";
import { scopedPackageFiles } from "../execution/scoped-package-files.js";

import {
  parseSkillManifest,
  SKILL_ATTACHMENT_PATH,
} from "./skill-import-service.js";

/**
 * 沙箱工作目录里的技能包读取，供「从工作目录导入」使用。
 *
 * 技能包的判定：**目录里有 `SKILL.md`**（大小写不敏感），同目录/子目录的其它文件作为
 * 附带文件（scripts/ references/ assets/ 等）。所有路径都相对**沙箱根**——调用方拿到的
 * 目录由 `resolveSandboxDir` 解析（工作目录映射优先，否则 `<沙箱根>/<画布UUID>`）。
 *
 * 护栏（不信任磁盘内容）：
 * - 路径不得越出沙箱根（`resolve` 后前缀校验，防 `../` 逃逸）；
 * - 扫描深度与目录数有限（不跟着 `node_modules`/`.git` 走，避免巨型目录卡死）；
 * - 单文件体积上限（二进制/超大文件跳过，技能包都是文本）。
 */

/** 扫描时跳过的目录名：依赖、版本库、缓存、构建产物。 */
export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  "dist",
  "build",
  ".next",
  ".turbo",
]);

/** 扫描与读取上限：外部目录导入与沙箱导入共用，避免两条路径各自放宽。 */
export const MAX_DEPTH = 3;
export const MAX_DIRS = 2000;
export const MAX_FILES = 200;
export const MAX_FILE_BYTES = 256 * 1024;
/** SKILL.md 允许更大（正文可能很长）。 */
export const MAX_SKILL_MD_BYTES = 1024 * 1024;

export interface SandboxSkillPackageCandidate {
  /** 相对沙箱根的目录路径（`/` 分隔） */
  path: string;
  name: string;
  description: string;
}

export interface SandboxSkillFileEntry {
  /** 相对**技能包根**的路径（`/` 分隔） */
  path: string;
  content: string;
}

/** 把绝对路径转成相对沙箱根的 POSIX 风格路径。 */
function toPosixRelative(root: string, absolute: string): string {
  return relative(root, absolute).split(sep).join("/");
}

function isSkillMd(fileName: string): boolean {
  return fileName.toLowerCase() === "skill.md";
}

/**
 * 在沙箱工作目录里列出技能包候选（含 SKILL.md 的目录，深度 ≤ MAX_DEPTH）。
 *
 * 解析不出 frontmatter 的目录也会列出（name 用目录名、描述为空），
 * 由用户决定是否导入；导入时再严格校验。
 */
export { resolveInsideRoot };

export function listSandboxSkillPackages(
  root: string,
  options: { maxDepth?: number } = {},
): SandboxSkillPackageCandidate[] {
  const rootAbsolute = resolve(root);
  const maxDepth = options.maxDepth ?? MAX_DEPTH;
  const found: SandboxSkillPackageCandidate[] = [];
  const queue: Array<{ dir: string; depth: number }> = [
    { dir: rootAbsolute, depth: 0 },
  ];
  let visited = 0;

  while (queue.length > 0 && visited < MAX_DIRS) {
    const current = queue.shift();
    if (!current) break;
    visited += 1;

    let entries: string[];
    try {
      entries = readdirSync(current.dir);
    } catch {
      continue;
    }

    if (current.depth > 0 && entries.some(isSkillMd)) {
      const candidatesDir = current.dir;
      const relativePath = toPosixRelative(rootAbsolute, candidatesDir);
      let name = relativePath.split("/").pop() ?? relativePath;
      let description = "";
      try {
        const manifest = parseSkillManifest(
          readFileSync(join(candidatesDir, "SKILL.md"), "utf8"),
        );
        name = manifest.name || name;
        description = manifest.description ?? "";
      } catch {
        // frontmatter 缺失/损坏：仍然列为候选，导入时报错
      }
      found.push({ path: relativePath, name, description });
      // 技能包内不再继续找嵌套包（避免 references/ 里的示例被当成技能）
      continue;
    }

    if (current.depth >= maxDepth) continue;
    for (const entry of entries) {
      if (SKIP_DIRS.has(entry) || entry.startsWith(".")) continue;
      const child = join(current.dir, entry);
      try {
        // lstat：符号链接既不当目录也不当文件，不跟随到白名单之外。
        if (!lstatSync(child).isDirectory()) continue;
      } catch {
        continue;
      }
      queue.push({ dir: child, depth: current.depth + 1 });
    }
  }

  return found.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * 读取一个技能包的全部文本文件（相对技能包根）。
 *
 * @param root 沙箱根
 * @param relativePath 技能包目录（相对沙箱根）
 * @throws Error 越界、目录不存在、缺 SKILL.md、文件数/体积超限
 */
export function readSandboxSkillPackage(
  root: string,
  relativePath: string,
  options?: { onlySkillFiles: boolean },
): SandboxSkillFileEntry[] {
  const rootAbsolute = resolve(root);
  const packageRoot = resolveInsideRoot(rootAbsolute, relativePath);

  let entries: string[];
  try {
    entries = readdirSync(packageRoot);
  } catch {
    throw new Error(`目录不可读：${relativePath}`);
  }
  if (!entries.some(isSkillMd)) {
    throw new Error(`目录里没有 SKILL.md：${relativePath}`);
  }

  const files: SandboxSkillFileEntry[] = [];
  const queue: string[] = [packageRoot];
  while (queue.length > 0) {
    const dir = queue.shift();
    if (!dir) break;
    // 仓库根目录可能同时包含项目源码，只有清单和附件属于该技能。
    const filterRoot = options?.onlySkillFiles && dir === packageRoot;
    for (const entry of readdirSync(dir)) {
      if (entry.startsWith(".") || SKIP_DIRS.has(entry)) continue;
      const child = join(dir, entry);
      let stat: ReturnType<typeof lstatSync>;
      try {
        stat = lstatSync(child);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        if (!filterRoot || SKILL_ATTACHMENT_PATH.test(`${entry}/`))
          queue.push(child);
        continue;
      }
      if (!stat.isFile()) continue;
      const isManifest = isSkillMd(entry);
      if (filterRoot && !isManifest) continue;
      const limit = isManifest ? MAX_SKILL_MD_BYTES : MAX_FILE_BYTES;
      if (stat.size > limit) continue;
      if (files.length >= MAX_FILES) {
        throw new Error(`技能包文件过多（超过 ${MAX_FILES} 个）。`);
      }
      files.push({
        path: toPosixRelative(packageRoot, child),
        content: readFileSync(child, "utf8"),
      });
    }
  }

  return files;
}

/** Code 读取只经 Task 授权与字节预算，不把导入读取计作模型全文观察。 */
export async function readScopedSkillPackage(
  scope: ExecutionScopeHandle,
  input: string,
): Promise<SandboxSkillFileEntry[]> {
  const packageRoot = await scope.resolvePath(input, "read");
  const files: SandboxSkillFileEntry[] = [];
  let totalBytes = 0;
  for await (const file of scopedPackageFiles(scope, packageRoot, {
    skipDirectories: SKIP_DIRS,
  })) {
    const path = relative(packageRoot, file).split(sep).join("/");
    if (
      !path ||
      path.startsWith("../") ||
      path
        .split("/")
        .some((part) => part.startsWith(".") || SKIP_DIRS.has(part))
    )
      continue;
    const binary = await readBinary(
      scope,
      file,
      scope.backend.limits.codeReadMaxBytes,
    );
    if (binary.bytes.includes(0)) continue;
    totalBytes += binary.bytes.length;
    if (totalBytes > scope.backend.limits.codeSearchMaxBytes)
      throw new Error("技能包总字节数超过工作区读取预算。");
    files.push({
      path,
      content: new TextDecoder("utf-8", { fatal: true }).decode(binary.bytes),
    });
    if (files.length > scope.backend.limits.codeSearchMaxResults)
      throw new Error("技能包文件数量超过工作区预算。");
  }
  if (!files.some((file) => isSkillMd(file.path)))
    throw new Error("技能包缺少 SKILL.md。");
  return files;
}

export async function listScopedSkillPackages(
  scope: ExecutionScopeHandle,
): Promise<SandboxSkillPackageCandidate[]> {
  const identity = scope.describe();
  const roots = [
    identity.rootDirectory,
    ...identity.additionalDirectories.map((entry) => entry.path),
  ];
  const candidates: SandboxSkillPackageCandidate[] = [];
  const visited = new Set<string>();
  let bytesRead = 0;
  for (const root of roots) {
    for await (const path of scopedPackageFiles(scope, root, {
      skipDirectories: SKIP_DIRS,
    })) {
      if (!isSkillMd(basename(path)) || visited.has(path)) continue;
      visited.add(path);
      const directory = dirname(path);
      if (
        candidates.some((candidate) =>
          directory.startsWith(`${candidate.path}${sep}`),
        )
      )
        continue;
      const binary = await readBinary(
        scope,
        path,
        scope.backend.limits.codeReadMaxBytes,
      );
      bytesRead += binary.bytes.length;
      if (bytesRead > scope.backend.limits.codeSearchMaxBytes)
        throw new Error("技能扫描总字节数超过工作区预算。");
      let name = basename(directory);
      let description = "";
      try {
        const manifest = parseSkillManifest(binary.bytes.toString("utf8"));
        name = manifest.name || name;
        description = manifest.description ?? "";
      } catch {}
      candidates.push({ path: directory, name, description });
      if (candidates.length > scope.backend.limits.codeSearchMaxResults)
        throw new Error("技能候选数量超过工作区预算。");
    }
  }
  return candidates.sort((a, b) => a.path.localeCompare(b.path));
}
