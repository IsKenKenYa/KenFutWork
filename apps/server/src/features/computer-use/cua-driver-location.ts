import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const UNIX_SOCKET_MAX_BYTES = 95;
const DEFAULT_HOST_BUNDLE_ID = "com.kenfutwork.desktop";
const HELPER_BUNDLE_NAMES = [
  "KenFutWork Computer Use.app",
  "KenFutWork Computer Use Dev.app",
] as const;

export interface CuaDriverBinaryLocation {
  available: true;
  binaryPath: string;
  source: "env" | "resources" | "bundle" | "workspace";
  helperAppPath?: string;
}

export interface CuaDriverBinaryMissing {
  available: false;
  reason: string;
}

export type CuaDriverBinaryResolution =
  | CuaDriverBinaryLocation
  | CuaDriverBinaryMissing;

function isExistingFile(filePath: string): boolean {
  try {
    return existsSync(filePath) && statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isExistingDirectory(dirPath: string): boolean {
  try {
    return existsSync(dirPath) && statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function binaryFileName(platform = process.platform): string {
  return platform === "win32" ? "cua-driver.exe" : "cua-driver";
}

function readBundleExecutable(infoPlistPath: string): string | undefined {
  try {
    if (!isExistingFile(infoPlistPath)) return undefined;
    const xml = readFileSync(infoPlistPath, "utf8");
    const match =
      /<key>\s*CFBundleExecutable\s*<\/key>\s*<string>\s*([^<]+?)\s*<\/string>/u.exec(
        xml,
      );
    const executable = match?.[1]?.trim();
    return executable && executable.length > 0 ? executable : undefined;
  } catch {
    return undefined;
  }
}

/** 从 `.app` 目录或 `.app/Contents/MacOS/<CFBundleExecutable>` 提取独立 Helper `.app` 根路径。 */
export function resolveCuaDriverAppBundle(
  targetPath: string,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  if (platform !== "darwin" || !targetPath.trim()) return undefined;
  const resolved = resolve(targetPath);
  if (resolved.endsWith(".app") && isExistingDirectory(resolved)) {
    const bundleExecutable = readBundleExecutable(
      join(resolved, "Contents", "Info.plist"),
    );
    if (
      bundleExecutable &&
      isExistingFile(join(resolved, "Contents", "MacOS", bundleExecutable))
    ) {
      return resolved;
    }
    return undefined;
  }
  const macOsDir = dirname(resolved);
  const contentsDir = dirname(macOsDir);
  const appDir = dirname(contentsDir);
  if (
    basename(macOsDir) === "MacOS" &&
    basename(contentsDir) === "Contents" &&
    appDir.endsWith(".app") &&
    isExistingDirectory(appDir)
  ) {
    const bundleExecutable = readBundleExecutable(
      join(contentsDir, "Info.plist"),
    );
    if (bundleExecutable && bundleExecutable === basename(resolved)) {
      return appDir;
    }
  }
  return undefined;
}

function appendHelperBundleCandidates(
  out: string[],
  baseDir: string,
  binName: string,
  platform: NodeJS.Platform,
): void {
  if (platform === "darwin") {
    for (const bundleName of HELPER_BUNDLE_NAMES) {
      out.push(join(baseDir, bundleName, "Contents", "MacOS", binName));
    }
  }
  out.push(join(baseDir, binName));
}

function buildLocationResult(
  binaryPath: string,
  source: CuaDriverBinaryLocation["source"],
  platform: NodeJS.Platform,
): CuaDriverBinaryLocation {
  const helperAppPath = resolveCuaDriverAppBundle(binaryPath, platform);
  return {
    available: true,
    binaryPath,
    source,
    ...(helperAppPath ? { helperAppPath } : {}),
  };
}

function safeModuleDir(): string | undefined {
  try {
    const raw = import.meta.url;
    if (!raw) return undefined;
    if (raw.startsWith("file://")) {
      return dirname(fileURLToPath(raw));
    }
    return dirname(resolve(raw));
  } catch {
    return undefined;
  }
}

function findWorkspaceCandidates(startDir: string, binName: string): string[] {
  const candidates: string[] = [];
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    const manifest = join(current, "apps", "cua-driver", "Cargo.toml");
    if (existsSync(manifest)) {
      candidates.push(
        join(current, "apps", "cua-driver", "target", "release", binName),
        join(current, "apps", "cua-driver", "target", "debug", binName),
      );
      break;
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return candidates;
}

/** 解析随包或本地开发构建的 `cua-driver` 可执行文件及 macOS Helper `.app`。 */
export function resolveCuaDriverBinary(options?: {
  envPath?: string | undefined;
  resourcesPath?: string | undefined;
  execPath?: string | undefined;
  cwd?: string | undefined;
  platform?: NodeJS.Platform | undefined;
}): CuaDriverBinaryResolution {
  const platform = options?.platform ?? process.platform;
  const binName = binaryFileName(platform);
  const envPath = options?.envPath ?? process.env.KENFUTWORK_CUA_DRIVER_PATH;
  if (typeof envPath === "string" && envPath.trim()) {
    const resolved = resolve(envPath.trim());
    if (
      platform === "darwin" &&
      resolved.endsWith(".app") &&
      isExistingDirectory(resolved)
    ) {
      const bundleExecutable = readBundleExecutable(
        join(resolved, "Contents", "Info.plist"),
      );
      const inner = bundleExecutable
        ? join(resolved, "Contents", "MacOS", bundleExecutable)
        : join(resolved, "Contents", "MacOS", binName);
      if (bundleExecutable && isExistingFile(inner)) {
        return {
          available: true,
          binaryPath: inner,
          source: "env",
          helperAppPath: resolved,
        };
      }
      return {
        available: false,
        reason: `KENFUTWORK_CUA_DRIVER_PATH 指向的 .app 缺少有效 CFBundleExecutable：${resolved}`,
      };
    }
    if (!isExistingFile(resolved)) {
      return {
        available: false,
        reason: `KENFUTWORK_CUA_DRIVER_PATH 指向的 cua-driver 不存在：${resolved}`,
      };
    }
    return buildLocationResult(resolved, "env", platform);
  }

  const resourcesPath =
    options?.resourcesPath ??
    (process as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const resourceCandidates: string[] = [];
    appendHelperBundleCandidates(
      resourceCandidates,
      join(resourcesPath, "app", "cua-driver"),
      binName,
      platform,
    );
    appendHelperBundleCandidates(
      resourceCandidates,
      join(resourcesPath, "cua-driver"),
      binName,
      platform,
    );
    resourceCandidates.push(join(resourcesPath, binName));
    for (const candidate of resourceCandidates) {
      if (isExistingFile(candidate)) {
        return buildLocationResult(candidate, "resources", platform);
      }
    }
  }

  const execPath = options?.execPath ?? process.execPath;
  if (execPath) {
    const execDir = dirname(resolve(execPath));
    const bundleCandidates: string[] = [];
    for (const dir of [
      join(execDir, "..", "..", "..", "cua-driver"),
      join(execDir, "..", "..", "..", "..", "Resources", "app", "cua-driver"),
      join(execDir, "..", "Resources", "app", "cua-driver"),
      join(execDir, "..", "Resources", "cua-driver"),
      join(execDir, "resources", "app", "cua-driver"),
      join(execDir, "app", "cua-driver"),
      join(execDir, "cua-driver"),
    ]) {
      appendHelperBundleCandidates(bundleCandidates, dir, binName, platform);
    }
    bundleCandidates.push(join(execDir, binName));
    for (const candidate of bundleCandidates.map((item) => resolve(item))) {
      if (isExistingFile(candidate)) {
        return buildLocationResult(candidate, "bundle", platform);
      }
    }
  }

  const moduleDir = safeModuleDir();
  const cwd = options?.cwd ?? process.cwd();
  const relativeBundleCandidates: string[] = [];
  for (const dir of [
    join(cwd, "cua-driver"),
    join(cwd, "app", "cua-driver"),
    ...(moduleDir
      ? [
          join(moduleDir, "..", "cua-driver"),
          join(moduleDir, "..", "..", "cua-driver"),
        ]
      : []),
  ]) {
    appendHelperBundleCandidates(
      relativeBundleCandidates,
      dir,
      binName,
      platform,
    );
  }
  for (const candidate of relativeBundleCandidates.map((item) =>
    resolve(item),
  )) {
    if (isExistingFile(candidate)) {
      return buildLocationResult(candidate, "bundle", platform);
    }
  }

  const workspaceCandidates = [
    ...(moduleDir ? findWorkspaceCandidates(moduleDir, binName) : []),
    ...findWorkspaceCandidates(cwd, binName),
  ];
  for (const candidate of workspaceCandidates) {
    if (isExistingFile(candidate)) {
      return buildLocationResult(candidate, "workspace", platform);
    }
  }

  return {
    available: false,
    reason:
      `未找到 cua-driver 可执行文件（${binName}）；` +
      "请设置 KENFUTWORK_CUA_DRIVER_PATH 或运行 cargo build --manifest-path apps/cua-driver/Cargo.toml -p cua-driver。",
  };
}

/** 为当前数据目录生成专用 Unix Domain Socket 或 Windows 命名管道路径。 */
export function resolveCuaDriverEndpoint(
  dataDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const normalized = resolve(dataDir);
  const digest = createHash("sha256")
    .update(normalized)
    .digest("hex")
    .slice(0, 12);
  if (platform === "win32") {
    return `\\\\.\\pipe\\kenfutwork-cua-driver-${digest}`;
  }
  const direct = join(normalized, "cua-driver.sock");
  if (Buffer.byteLength(direct, "utf8") <= UNIX_SOCKET_MAX_BYTES) {
    return direct;
  }
  return join(homedir(), ".cache", "kenfutwork", `cua-${digest}.sock`);
}

export function resolveCuaHostBundleId(execPath = process.execPath): string {
  if (execPath.includes("KenFutWork.app")) return DEFAULT_HOST_BUNDLE_ID;
  return DEFAULT_HOST_BUNDLE_ID;
}
