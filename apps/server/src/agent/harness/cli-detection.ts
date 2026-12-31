/**
 * 本机 CLI 可执行文件与启动方式探测（含 nvm 多版本目录与 Windows shim 解析）。
 *
 * 改编自 milind-soni/OpenMausBot（commit f5cd8f9b3db3ef629d971f8ee2913a20f02a25bf，
 * Apache License 2.0，排除 enterprise/）：吸收 `server/drivers/antigravity-found-cli.ts`
 * 与 `env-path.ts` 的跨平台候选路径识别逻辑，修改为适配 KenFutWork 的缓存治理与 Windows nvm 目录探测。
 */
import { execFile } from "node:child_process";
import { constants, existsSync } from "node:fs";
import {
  access,
  open,
  readdir,
  readFile,
  realpath,
  stat,
} from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";

export interface DetectedCli {
  /** 解析出的真实可执行文件路径（或 .cmd/.bat shim 路径）。 */
  binaryPath: string;
  /** 实际启动时传给 spawn 的可执行文件（Windows npm shim 尽量解析为 node.exe）。 */
  command: string;
  /** 实际启动时前置给业务参数的前缀参数。 */
  prefixArgs: readonly string[];
  /** 可选额外 env（如指向对应 nvm 版本的 PATH）。 */
  extraEnv?: Record<string, string>;
  /** 版本字符串（探测成功时非空）。 */
  version?: string;
}

interface CacheEntry {
  expiresAt: number;
  result: DetectedCli | null;
}

const probeCache = new Map<string, CacheEntry>();
const inFlightProbes = new Map<string, Promise<DetectedCli | null>>();
const SEARCH_DIRS_CACHE_TTL_MS = 30_000;
let cacheGeneration = 0;
let searchDirsCache: {
  key: string;
  expiresAt: number;
  dirs: string[];
} | null = null;
let searchDirsInFlight: {
  key: string;
  promise: Promise<string[]>;
} | null = null;

export function clearCliProbeCache(): void {
  cacheGeneration += 1;
  probeCache.clear();
  inFlightProbes.clear();
  searchDirsCache = null;
  searchDirsInFlight = null;
}

/** 从 nvm-windows / POSIX nvm 目录枚举所有已安装 Node 版本的 bin 目录（新版本优先）。 */
async function listNvmBinDirs(env: NodeJS.ProcessEnv): Promise<string[]> {
  const dirs: string[] = [];
  const roots = [
    env.NVM_HOME,
    process.platform === "win32" ? "D:\\nvm" : undefined,
    process.platform === "win32"
      ? join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "nvm")
      : join(env.NVM_DIR ?? join(homedir(), ".nvm"), "versions", "node"),
  ].filter((value): value is string => Boolean(value?.trim()));

  const seenRoots = new Set<string>();
  for (const root of roots) {
    if (seenRoots.has(root)) continue;
    seenRoots.add(root);
    try {
      const entries = await readdir(root, { withFileTypes: true });
      const versions = entries
        .filter((entry) => entry.isDirectory() && /^v\d+/u.test(entry.name))
        .map((entry) => entry.name)
        .sort((left, right) => compareVersionNames(right, left));
      for (const version of versions) {
        dirs.push(
          process.platform === "win32"
            ? join(root, version)
            : join(root, version, "bin"),
        );
      }
    } catch {
      /* 目录不存在或无读取权限时跳过 */
    }
  }
  return dirs;
}

function compareVersionNames(left: string, right: string): number {
  const parse = (name: string) =>
    name
      .replace(/^v/u, "")
      .split(".")
      .map((part) => Number.parseInt(part, 10) || 0);
  const a = parse(left);
  const b = parse(right);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 构造包含 PATH、常见本机安装目录与 nvm 各版本的搜索目录清单（默认进程环境 30s 复用）。 */
export async function buildCliSearchDirs(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const isDefaultEnv = env === process.env;
  const cacheKey = isDefaultEnv
    ? `${env.PATH ?? env.Path ?? ""}\0${env.NVM_DIR ?? ""}\0${env.NVM_HOME ?? ""}`
    : "";
  if (
    isDefaultEnv &&
    searchDirsCache &&
    searchDirsCache.key === cacheKey &&
    searchDirsCache.expiresAt > Date.now()
  ) {
    return searchDirsCache.dirs;
  }
  if (isDefaultEnv && searchDirsInFlight?.key === cacheKey) {
    return searchDirsInFlight.promise;
  }

  const generation = cacheGeneration;
  const compute = async (): Promise<string[]> => {
    const home = env.USERPROFILE || env.HOME || homedir();
    const raw = [
      ...(env.PATH || env.Path || "").split(delimiter),
      join(home, ".local", "bin"),
      join(home, "bin"),
      join(home, ".bun", "bin"),
      join(home, ".cargo", "bin"),
      ...(process.platform === "win32"
        ? [
            join(env.APPDATA ?? join(home, "AppData", "Roaming"), "npm"),
            join(
              env.LOCALAPPDATA ?? join(home, "AppData", "Local"),
              "Programs",
            ),
          ]
        : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]),
      ...(await listNvmBinDirs(env)),
    ];
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const trimmed = item.trim();
      if (!trimmed) continue;
      const key =
        process.platform === "win32" ? trimmed.toLowerCase() : trimmed;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!isDefaultEnv || existsSync(trimmed)) {
        deduped.push(trimmed);
      }
    }
    if (isDefaultEnv && generation === cacheGeneration) {
      searchDirsCache = {
        key: cacheKey,
        expiresAt: Date.now() + SEARCH_DIRS_CACHE_TTL_MS,
        dirs: deduped,
      };
    }
    return deduped;
  };

  if (!isDefaultEnv) {
    return compute();
  }
  const promise = compute().finally(() => {
    if (searchDirsInFlight?.promise === promise) {
      searchDirsInFlight = null;
    }
  });
  searchDirsInFlight = { key: cacheKey, promise };
  return promise;
}

async function isDirectoryPath(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch {
    return false;
  }
}

async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    if (!(await stat(filePath)).isFile()) return false;
    await access(
      filePath,
      process.platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    return existsSync(filePath);
  } catch {
    return false;
  }
}

/** 判定路径是否为编辑器壳之外的独立可执行程序（源自 OpenMausBot antigravity-found-cli.ts）。 */
export async function isCompiledProgramOutsideApp(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  try {
    const real = await realpath(filePath);
    if (/\.app[\\/]/iu.test(real)) return false;
    const handle = await open(real, "r");
    try {
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0);
      if (bytesRead < 2) return false;
      if (platform === "win32") return buffer[0] === 0x4d && buffer[1] === 0x5a;
      const magic = [
        [0x7f, 0x45, 0x4c, 0x46],
        [0xcf, 0xfa, 0xed, 0xfe],
        [0xce, 0xfa, 0xed, 0xfe],
        [0xca, 0xfe, 0xba, 0xbe],
      ];
      return (
        bytesRead === 4 &&
        magic.some((sig) => sig.every((byte, idx) => buffer[idx] === byte))
      );
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

/**
 * 解析 Windows npm `.cmd` shim，优先还原为 `node.exe <js入口>`，
 * 避免 CVE-2024-27980 的 EINVAL 与多余 `cmd.exe` 子进程树。
 */
export async function resolveWindowsShimLaunch(binaryPath: string): Promise<{
  command: string;
  prefixArgs: readonly string[];
  extraEnv?: Record<string, string>;
}> {
  if (process.platform !== "win32") {
    return { command: binaryPath, prefixArgs: [] };
  }
  const lower = binaryPath.toLowerCase();
  if (
    lower.endsWith(".js") ||
    lower.endsWith(".mjs") ||
    lower.endsWith(".cjs")
  ) {
    return { command: process.execPath, prefixArgs: [binaryPath] };
  }
  if (!lower.endsWith(".cmd") && !lower.endsWith(".bat")) {
    return { command: binaryPath, prefixArgs: [] };
  }
  const dir = dirname(binaryPath);
  const pathPrefix = { PATH: `${dir}${delimiter}${process.env.PATH ?? ""}` };
  try {
    const content = await readFile(binaryPath, "utf8");
    // 典型 npm cmd shim："%dp0%\node.exe"  "%dp0%\node_modules\pkg\bin\cli.js" %*
    // 或：endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\..." %*
    const match =
      /"%(?:dp0|~dp0)%\\([^"]+\.(?:[cm]?js))"\s+%\*/iu.exec(content) ??
      /"%(?:dp0|~dp0)%\\([^"]+\.exe)"\s+%\*/iu.exec(content);
    if (match?.[1]) {
      const target = resolve(dir, match[1]);
      if (existsSync(target)) {
        if (target.toLowerCase().endsWith(".exe")) {
          return { command: target, prefixArgs: [], extraEnv: pathPrefix };
        }
        const siblingNode = join(dir, "node.exe");
        const nodeCommand = existsSync(siblingNode)
          ? siblingNode
          : process.execPath;
        return {
          command: nodeCommand,
          prefixArgs: [target],
          extraEnv: pathPrefix,
        };
      }
    }
  } catch {
    /* 解析失败时退回 cmd.exe 显式调用 */
  }
  return {
    command: process.env.ComSpec || "cmd.exe",
    prefixArgs: ["/d", "/s", "/c", binaryPath],
    extraEnv: pathPrefix,
  };
}

function candidateNames(name: string): string[] {
  if (isAbsolute(name) || process.platform !== "win32") return [name];
  if (/\.(?:exe|cmd|bat|com)$/iu.test(name)) return [name];
  return [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name];
}

export async function probeCliVersion(
  launch: Pick<DetectedCli, "command" | "prefixArgs" | "extraEnv">,
  versionArgs: readonly string[] = ["--version"],
  timeoutMs = 2_500,
): Promise<string | undefined> {
  return new Promise((resolveVersion) => {
    execFile(
      launch.command,
      [...launch.prefixArgs, ...versionArgs],
      {
        timeout: timeoutMs,
        windowsHide: true,
        env: { ...process.env, ...(launch.extraEnv ?? {}) },
      },
      (error, stdout, stderr) => {
        if (error) {
          resolveVersion(undefined);
          return;
        }
        const line = `${stdout || ""}\n${stderr || ""}`
          .split(/\r?\n/u)
          .map((item) => item.trim())
          .find(Boolean);
        resolveVersion(line?.slice(0, 100));
      },
    );
  });
}

export interface FindCliOptions {
  names: readonly string[];
  explicitPath?: string;
  requireCompiledOutsideApp?: boolean;
  probeVersion?: boolean;
  cacheTtlMs?: number;
  env?: NodeJS.ProcessEnv;
}

export async function findLocalCli(
  options: FindCliOptions,
): Promise<DetectedCli | null> {
  const env = options.env ?? process.env;
  const ttl =
    options.cacheTtlMs ?? AGENT_GOVERNANCE_DEFAULTS.cliDriverProbeCacheTtlMs;
  const cacheKey = JSON.stringify({
    names: options.names,
    explicitPath: options.explicitPath ?? null,
    requireCompiled: options.requireCompiledOutsideApp === true,
    probeVersion: options.probeVersion === true,
  });
  const cached = probeCache.get(cacheKey);
  if (ttl > 0 && cached && cached.expiresAt > Date.now()) return cached.result;

  const useSingleFlight = ttl > 0 && env === process.env;
  if (useSingleFlight) {
    const existing = inFlightProbes.get(cacheKey);
    if (existing) return existing;
  }

  const generation = cacheGeneration;
  const runProbe = async (): Promise<DetectedCli | null> => {
    let foundPath: string | null = null;
    const explicitPath = options.explicitPath?.trim();
    if (explicitPath) {
      if (await isDirectoryPath(explicitPath)) {
        // 用户通过文件夹选择器指定所在目录时，只在该目录内匹配当前驱动的 CLI 文件名，
        // 不把目录本身当可执行文件，也不静默回落到其他 PATH。
        outerDir: for (const rawName of options.names) {
          for (const variant of candidateNames(rawName)) {
            const candidate = join(explicitPath, variant);
            if (!(await isExecutableFile(candidate))) continue;
            if (
              options.requireCompiledOutsideApp &&
              !(await isCompiledProgramOutsideApp(candidate))
            ) {
              continue;
            }
            foundPath = candidate;
            break outerDir;
          }
        }
      } else if (await isExecutableFile(explicitPath)) {
        foundPath = explicitPath;
      } else {
        const searchDirs = await buildCliSearchDirs(env);
        outerExplicit: for (const dir of searchDirs) {
          for (const variant of candidateNames(explicitPath)) {
            const candidate = join(dir, variant);
            if (!(await isExecutableFile(candidate))) continue;
            if (
              options.requireCompiledOutsideApp &&
              !(await isCompiledProgramOutsideApp(candidate))
            ) {
              continue;
            }
            foundPath = candidate;
            break outerExplicit;
          }
        }
      }
    } else {
      const searchDirs = await buildCliSearchDirs(env);
      outer: for (const rawName of options.names) {
        if (isAbsolute(rawName)) {
          if (await isExecutableFile(rawName)) {
            if (
              !options.requireCompiledOutsideApp ||
              (await isCompiledProgramOutsideApp(rawName))
            ) {
              foundPath = rawName;
              break;
            }
          }
          continue;
        }
        const variants = candidateNames(rawName);
        for (const dir of searchDirs) {
          for (const variant of variants) {
            const candidate = join(dir, variant);
            if (!(await isExecutableFile(candidate))) continue;
            if (
              options.requireCompiledOutsideApp &&
              !(await isCompiledProgramOutsideApp(candidate))
            ) {
              continue;
            }
            foundPath = candidate;
            break outer;
          }
        }
      }
    }

    let result: DetectedCli | null = null;
    if (foundPath) {
      const launch = await resolveWindowsShimLaunch(foundPath);
      const version = options.probeVersion
        ? await probeCliVersion(launch)
        : undefined;
      result = {
        binaryPath: foundPath,
        command: launch.command,
        prefixArgs: launch.prefixArgs,
        ...(launch.extraEnv ? { extraEnv: launch.extraEnv } : {}),
        ...(version ? { version } : {}),
      };
    }

    if (ttl > 0 && generation === cacheGeneration) {
      probeCache.set(cacheKey, { expiresAt: Date.now() + ttl, result });
    }
    return result;
  };

  if (!useSingleFlight) {
    return runProbe();
  }
  const task = runProbe().finally(() => {
    if (inFlightProbes.get(cacheKey) === task) {
      inFlightProbes.delete(cacheKey);
    }
  });
  inFlightProbes.set(cacheKey, task);
  return task;
}
