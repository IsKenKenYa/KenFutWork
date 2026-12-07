import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const UNIX_SOCKET_MAX_BYTES = 95;
const DEFAULT_HOST_BUNDLE_ID = "com.kenfutwork.desktop";

export interface CuaDriverBinaryLocation {
  available: true;
  binaryPath: string;
  source: "env" | "resources" | "bundle" | "workspace";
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

function binaryFileName(platform = process.platform): string {
  return platform === "win32" ? "cua-driver.exe" : "cua-driver";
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

/** 解析随包或本地开发构建的 `cua-driver` 可执行文件路径。 */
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
    if (!isExistingFile(resolved)) {
      return {
        available: false,
        reason: `KENFUTWORK_CUA_DRIVER_PATH 指向的 cua-driver 不存在：${resolved}`,
      };
    }
    return { available: true, binaryPath: resolved, source: "env" };
  }

  const resourcesPath =
    options?.resourcesPath ??
    (process as { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const resourceCandidates = [
      join(resourcesPath, "app", "cua-driver", binName),
      join(resourcesPath, "cua-driver", binName),
      join(resourcesPath, binName),
    ];
    for (const candidate of resourceCandidates) {
      if (isExistingFile(candidate)) {
        return { available: true, binaryPath: candidate, source: "resources" };
      }
    }
  }

  const execPath = options?.execPath ?? process.execPath;
  if (execPath) {
    const execDir = dirname(resolve(execPath));
    const bundleCandidates = [
      join(execDir, "..", "..", "..", "cua-driver", binName),
      join(
        execDir,
        "..",
        "..",
        "..",
        "..",
        "Resources",
        "app",
        "cua-driver",
        binName,
      ),
      join(execDir, "..", "Resources", "app", "cua-driver", binName),
      join(execDir, "..", "Resources", "cua-driver", binName),
      join(execDir, "resources", "app", "cua-driver", binName),
      join(execDir, "app", "cua-driver", binName),
      join(execDir, "cua-driver", binName),
      join(execDir, binName),
    ].map((item) => resolve(item));
    for (const candidate of bundleCandidates) {
      if (isExistingFile(candidate)) {
        return { available: true, binaryPath: candidate, source: "bundle" };
      }
    }
  }

  const moduleDir = safeModuleDir();
  const cwd = options?.cwd ?? process.cwd();
  const relativeBundleCandidates = [
    join(cwd, "cua-driver", binName),
    join(cwd, "app", "cua-driver", binName),
    ...(moduleDir
      ? [
          join(moduleDir, "..", "cua-driver", binName),
          join(moduleDir, "..", "..", "cua-driver", binName),
        ]
      : []),
  ].map((item) => resolve(item));
  for (const candidate of relativeBundleCandidates) {
    if (isExistingFile(candidate)) {
      return { available: true, binaryPath: candidate, source: "bundle" };
    }
  }

  const workspaceCandidates = [
    ...(moduleDir ? findWorkspaceCandidates(moduleDir, binName) : []),
    ...findWorkspaceCandidates(cwd, binName),
  ];
  for (const candidate of workspaceCandidates) {
    if (isExistingFile(candidate)) {
      return { available: true, binaryPath: candidate, source: "workspace" };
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
  const shortFallback = join(
    homedir(),
    ".cache",
    "kenfutwork",
    `cua-${digest}.sock`,
  );
  return shortFallback;
}

export function resolveCuaHostBundleId(execPath = process.execPath): string {
  if (execPath.includes("KenFutWork.app")) return DEFAULT_HOST_BUNDLE_ID;
  return DEFAULT_HOST_BUNDLE_ID;
}
