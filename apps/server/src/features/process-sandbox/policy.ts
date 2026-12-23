import { realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { SandboxRuntimeConfig } from "@anthropic-ai/sandbox-runtime";
import type { SandboxProcessScope as CodeExecutionScope } from "./types.js";
import { ProcessSandboxError } from "./types.js";

export function pathWithin(path: string, root: string): boolean {
  const remainder = relative(root, path);
  return (
    remainder === "" ||
    (remainder !== ".." &&
      !remainder.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) &&
      !isAbsolute(remainder))
  );
}

export async function commandDirectory(
  scope: CodeExecutionScope,
  requested?: string,
): Promise<string> {
  const path = await realpath(resolve(scope.rootDirectory, requested ?? "."));
  if (scope.sandboxMode === "danger-full-access") return path;
  const roots = [
    scope.rootDirectory,
    ...scope.additionalDirectories.map((directory) => directory.path),
  ];
  const canonical = await Promise.all(roots.map((root) => realpath(root)));
  if (!canonical.some((root) => pathWithin(path, root))) {
    throw new ProcessSandboxError(
      "invalid_process_request",
      "命令 cwd 不在 Task 的授权目录中。",
    );
  }
  return path;
}

/**
 * 平台启动器/动态库的固定读取基线；项目目录授权仍来自 scope。
 *
 * `denyRead: ["/"]` 之下，凡是不在此清单里的前缀都读不到，也就 exec 不了。Apple
 * Silicon 的第三方工具链装在 `/opt/homebrew`，**不在已授予的 `/usr` 之下**：缺了它，
 * 沙箱内 `env git …` 会以 `Operation not permitted` 失败——影子检查点与用户自己的
 * `git`/`rg`/`python3` 命令同时失效。这是 Windows 侧 ProgramFiles 读取基线的对等项：
 * 只覆盖已安装软件目录，不含任何用户数据（`/Users` 仍在拒绝侧）。
 */
export function unixRuntimeReadRoots(
  extra: readonly string[] = [],
  platform: NodeJS.Platform = process.platform,
): string[] {
  const packageEntry = createRequire(import.meta.url).resolve(
    "@anthropic-ai/sandbox-runtime",
  );
  return [
    ...new Set([
      "/usr",
      "/bin",
      "/sbin",
      "/lib",
      "/lib64",
      "/dev",
      "/proc",
      "/run",
      "/etc",
      "/private/etc",
      "/System",
      "/Library",
      ...(platform === "darwin"
        ? [
            "/opt/homebrew",
            // 缺失 selector 的 readlink 会检查父级 /var vnode；只开放目录本身。
            // 固定 SRT 将单字符 glob 编译为首尾锚定 regex，不开放任何子树。
            "/[v]ar",
            "/private/[v]ar",
            // xcode-select 查询当前工具链；父目录只开放自身，链接单独允许读取。
            "/var/[d]b",
            "/private/var/[d]b",
            "/var/db/xcode_select_link",
            "/private/var/db/xcode_select_link",
          ]
        : []),
      // Darwin 的 /bin/sh 经此系统 selector 解析；只允许系统 selector，不放开 /var。
      "/var/select",
      "/private/var/select",
      dirname(process.execPath),
      dirname(dirname(packageEntry)),
      ...extra,
    ]),
  ];
}

/** 同一 inode 的 Darwin 系统别名；只派生获准子目录，不授予别名的整个父树。 */
function directorySpellings(path: string): string[] {
  if (process.platform !== "darwin") return [path];
  for (const prefix of ["/var", "/tmp", "/etc"]) {
    const canonical = `/private${prefix}`;
    if (pathWithin(path, canonical))
      return [path, path.replace(canonical, prefix)];
    if (pathWithin(path, prefix)) return [path, `/private${path}`];
  }
  return [path];
}

/** 系统选择器由 macOS 管理；Xcode 同时需要读取自身的应用资源与动态库。 */
async function selectedDeveloperReadRoots(): Promise<string[]> {
  if (process.platform !== "darwin") return [];
  try {
    const developer = await realpath("/var/select/developer_dir");
    return developer.endsWith(".app/Contents/Developer")
      ? [developer, dirname(developer)]
      : [developer];
  } catch (error) {
    // 未显式选择工具链时系统链接可以不存在，标准工具目录仍由读取基线覆盖。
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function unixPolicy(input: {
  scope: CodeExecutionScope;
  temporaryDirectory: string;
  privateDirectory: string;
  runtimeReadRoots?: readonly string[];
  runtimeWriteRoots?: readonly string[];
  extraAllowedDomains?: readonly string[];
  network: {
    allowedDomains: readonly string[];
    deniedDomains: readonly string[];
  };
  internalWriteRoots?: readonly string[];
}): Promise<SandboxRuntimeConfig> {
  const root = await realpath(input.scope.rootDirectory);
  const additional = await Promise.all(
    input.scope.additionalDirectories.map(async (directory) => ({
      ...directory,
      path: await realpath(directory.path),
    })),
  );
  const runtimeWrite =
    input.scope.sandboxMode === "read-only"
      ? []
      : await Promise.all(
          (input.runtimeWriteRoots ?? []).map(async (entry) => {
            try {
              return await realpath(entry);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ENOENT")
                return null;
              throw error;
            }
          }),
        );
  const resolvedRuntimeWrite = runtimeWrite.filter(
    (entry): entry is string => entry !== null,
  );
  const writable =
    input.scope.sandboxMode === "read-only"
      ? []
      : [
          root,
          ...additional
            .filter((directory) => directory.access === "read-write")
            .map((directory) => directory.path),
          ...resolvedRuntimeWrite,
        ];
  const readOnly = additional
    .filter((directory) => directory.access === "read-only")
    .map((directory) => directory.path);
  const temporaryDirectory = await realpath(input.temporaryDirectory);
  const privateDirectory = await realpath(input.privateDirectory);
  const mergedAllowedDomains =
    input.scope.sandboxMode === "read-only"
      ? []
      : [
          ...new Set([
            ...input.network.allowedDomains,
            ...(input.extraAllowedDomains ?? []),
          ]),
        ];
  return {
    network: {
      allowedDomains: mergedAllowedDomains,
      deniedDomains: [...input.network.deniedDomains],
      strictAllowlist: true,
    },
    filesystem: {
      denyRead: ["/", ...directorySpellings(privateDirectory)],
      allowRead: [
        root,
        ...additional.map((directory) => directory.path),
        ...resolvedRuntimeWrite,
        temporaryDirectory,
        ...(input.internalWriteRoots ?? []),
        ...unixRuntimeReadRoots([
          ...(input.runtimeReadRoots ?? []),
          ...(await selectedDeveloperReadRoots()),
        ]),
      ].flatMap(directorySpellings),
      allowWrite: [
        ...writable,
        temporaryDirectory,
        ...(input.internalWriteRoots ?? []),
      ].flatMap(directorySpellings),
      denyWrite: [
        privateDirectory,
        "/tmp/claude",
        "/private/tmp/claude",
        ...readOnly,
      ].flatMap(directorySpellings),
      allowGitConfig: true,
    },
    allowAppleEvents: false,
    enableWeakerNestedSandbox: false,
    enableWeakerNetworkIsolation: false,
  };
}
