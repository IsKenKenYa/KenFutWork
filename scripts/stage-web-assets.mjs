import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(resolve(root, "apps/web/package.json"));
const webPublic = resolve(root, "apps/web/public");
const iconsSource = resolve(
  root,
  "apps/web/src/components/workbench/zcode/public/material-icons",
);
const iconsTarget = resolve(webPublic, "material-icons");
const cmapsSource = join(
  dirname(require.resolve("pdfjs-dist/package.json")),
  "cmaps",
);
const cmapsTarget = resolve(webPublic, "pdfjs/cmaps");
const HASH_MARKER_NAME = ".kfw-stage-hash";

async function collectFileEntries(rootDir, currentDir, entries) {
  const dirents = await readdir(currentDir, { withFileTypes: true });
  for (const dirent of dirents) {
    if (dirent.name === HASH_MARKER_NAME) continue;
    const fullPath = join(currentDir, dirent.name);
    if (dirent.isDirectory()) {
      await collectFileEntries(rootDir, fullPath, entries);
    } else if (dirent.isFile() || dirent.isSymbolicLink()) {
      const fileStat = await stat(fullPath);
      entries.push({
        rel: relative(rootDir, fullPath).replaceAll("\\", "/"),
        size: fileStat.size,
        mtimeMs: Math.trunc(fileStat.mtimeMs),
      });
    }
  }
}

async function computeDirManifest(dirPath, includeMtime) {
  try {
    const entries = [];
    await collectFileEntries(dirPath, dirPath, entries);
    if (entries.length === 0) return null;
    entries.sort((a, b) => a.rel.localeCompare(b.rel));
    const hash = createHash("sha256");
    for (const item of entries) {
      hash.update(
        includeMtime
          ? `${item.rel}\0${item.size}\0${item.mtimeMs}\n`
          : `${item.rel}\0${item.size}\n`,
      );
    }
    return hash.digest("hex");
  } catch {
    return null;
  }
}

async function readSavedStamp(targetDir) {
  try {
    const raw = await readFile(join(targetDir, HASH_MARKER_NAME), "utf8");
    const parsed = JSON.parse(raw);
    if (
      typeof parsed?.sourceHash === "string" &&
      typeof parsed?.structureHash === "string"
    ) {
      return parsed;
    }
  } catch {
    // 缺失或损坏时回退全量同步。
  }
  return null;
}

async function syncDirectoryIfChanged(sourceDir, targetDir) {
  const [sourceHash, sourceStructureHash, savedStamp, targetStructureHash] =
    await Promise.all([
      computeDirManifest(sourceDir, true),
      computeDirManifest(sourceDir, false),
      readSavedStamp(targetDir),
      computeDirManifest(targetDir, false),
    ]);
  if (
    sourceHash &&
    sourceStructureHash &&
    savedStamp &&
    targetStructureHash &&
    savedStamp.sourceHash === sourceHash &&
    savedStamp.structureHash === sourceStructureHash &&
    targetStructureHash === sourceStructureHash
  ) {
    return false;
  }
  await rm(targetDir, { recursive: true, force: true });
  await mkdir(dirname(targetDir), { recursive: true });
  await cp(sourceDir, targetDir, { recursive: true });
  if (sourceHash && sourceStructureHash) {
    await writeFile(
      join(targetDir, HASH_MARKER_NAME),
      `${JSON.stringify({ sourceHash, structureHash: sourceStructureHash })}\n`,
      "utf8",
    );
  }
  return true;
}

await mkdir(webPublic, { recursive: true });
await rm(resolve(webPublic, "code-ui"), { recursive: true, force: true });
const [iconsUpdated, cmapsUpdated] = await Promise.all([
  syncDirectoryIfChanged(iconsSource, iconsTarget),
  syncDirectoryIfChanged(cmapsSource, cmapsTarget),
]);
if (iconsUpdated || cmapsUpdated) {
  process.stdout.write("已准备同页 Web 静态图标与 PDF CMap 资源。\n");
} else {
  process.stdout.write(
    "同页 Web 静态图标与 PDF CMap 资源已是最新，已跳过复制。\n",
  );
}
