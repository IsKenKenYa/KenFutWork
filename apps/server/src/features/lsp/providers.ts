import { access, constants, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import type { LspServerCommand, LspServerProvider } from "./types.js";

/**
 * 内置语言服务器探测：只声明可执行程序与参数，不绑定用户目录。
 * 进程启动、环境清理与协议细节在 `service.ts` / `jsonrpc-client.ts`。
 */

export interface ResolvedLanguageServer {
  provider: LspServerProvider;
  command: LspServerCommand;
  executable: string;
}

/**
 * 语言服务器继承的最小环境：工具链缓存目录（HOME、CARGO_HOME、GOROOT 等）
 * 是语言服务器索引依赖的入口；provider keys 与数据库凭据不属于语言服务器，
 * 因此按白名单单独构造，不整份继承 `process.env`（BYOK 凭据边界）。
 */
const LANGUAGE_SERVER_ENV_KEYS = [
  "PATH",
  "PATHEXT",
  "HOME",
  "USERPROFILE",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TMPDIR",
  "TEMP",
  "TMP",
  "XDG_CACHE_HOME",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "GOPATH",
  "GOROOT",
  "NODE_PATH",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
] as const;

export function languageServerEnvironment(
  ambient: NodeJS.ProcessEnv,
  explicit: Readonly<Record<string, string>> = {},
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of LANGUAGE_SERVER_ENV_KEYS) {
    const value = ambient[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(explicit)) {
    if (key.includes("=") || key.includes("\0") || value.includes("\0"))
      throw new Error("语言服务器环境包含无效的变量名或内容。");
    env[key] = value;
  }
  return env;
}

/** 内置 TypeScript / JavaScript 服务器（PATH 优先，找不到时回退项目 node_modules/.bin）。 */
const TYPESCRIPT_PROVIDER: LspServerProvider = {
  id: "builtin:typescript",
  languageId: "typescript",
  displayName: "TypeScript / JavaScript",
  extensionToLanguage: {
    ".ts": "typescript",
    ".mts": "typescript",
    ".cts": "typescript",
    ".tsx": "typescriptreact",
    ".js": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".jsx": "javascriptreact",
  },
  commands: [
    {
      command: "typescript-language-server",
      args: ["--stdio"],
      // TypeScript 服务器通常是项目 devDependency；只对这一项信任工作目录里的安装。
      preferWorkspaceBin: true,
      installHint:
        "在项目目录执行 npm install -D typescript-language-server typescript，或全局安装后确认它在 PATH 上。",
    },
  ],
};

/** 内置 Python 服务器：优先 Pyright，其次 python-lsp-server。 */
const PYTHON_PROVIDER: LspServerProvider = {
  id: "builtin:python",
  languageId: "python",
  displayName: "Python",
  extensionToLanguage: { ".py": "python", ".pyi": "python" },
  commands: [
    {
      command: "pyright-langserver",
      args: ["--stdio"],
      installHint: "执行 npm install -g pyright，或在项目目录安装 pyright。",
    },
    {
      command: "pylsp",
      args: [],
      installHint: "或执行 pip install python-lsp-server 安装 pylsp。",
    },
  ],
};

/** 内置 Go 服务器。 */
const GO_PROVIDER: LspServerProvider = {
  id: "builtin:go",
  languageId: "go",
  displayName: "Go",
  extensionToLanguage: { ".go": "go" },
  commands: [
    {
      command: "gopls",
      args: [],
      installHint: "执行 go install golang.org/x/tools/gopls@latest。",
    },
  ],
};

/** 内置 Rust 服务器。 */
const RUST_PROVIDER: LspServerProvider = {
  id: "builtin:rust",
  languageId: "rust",
  displayName: "Rust",
  extensionToLanguage: { ".rs": "rust" },
  commands: [
    {
      command: "rust-analyzer",
      args: [],
      installHint: "执行 rustup component add rust-analyzer。",
    },
  ],
};

export const BUILTIN_LSP_SERVER_PROVIDERS: readonly LspServerProvider[] = [
  TYPESCRIPT_PROVIDER,
  PYTHON_PROVIDER,
  GO_PROVIDER,
  RUST_PROVIDER,
];

export interface ResolveLanguageServerOptions {
  /**
   * 是否允许回退项目 `node_modules/.bin`；默认关闭（Secure-by-Default），
   * 仅非只读写入模式下显式开启，避免只读分析或未声明调用方运行项目目录内的未知脚本。
   */
  allowWorkspaceBin?: boolean;
}

/**
 * 解析可执行文件：绝对/带路径的候选直接检查；裸名称先按 PATH 顺序找全局
 * 语言服务器，找不到时才在允许时回退工作目录 `node_modules/.bin`。返回
 * 第一个可执行文件，都没有时返回 null，由服务层组合可读的安装提示。
 */
export async function resolveLanguageServer(
  provider: LspServerProvider,
  workspaceRoot: string,
  ambient: NodeJS.ProcessEnv = process.env,
  options: ResolveLanguageServerOptions = {},
): Promise<ResolvedLanguageServer | null> {
  const allowWorkspaceBin = options.allowWorkspaceBin ?? false;
  for (const command of provider.commands) {
    const executable = await probeCommand(
      command.command,
      workspaceRoot,
      allowWorkspaceBin,
      command.preferWorkspaceBin === true && allowWorkspaceBin,
      ambient,
    );
    if (executable) return { provider, command, executable };
  }
  return null;
}

function isInsideWorkspace(
  candidatePath: string,
  workspaceRoot: string,
): boolean {
  const rel = relative(resolve(workspaceRoot), resolve(candidatePath));
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function probeCommand(
  command: string,
  workspaceRoot: string,
  allowWorkspaceBin: boolean,
  preferWorkspaceBin: boolean,
  ambient: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (isAbsolute(command)) {
    if (!allowWorkspaceBin && isInsideWorkspace(command, workspaceRoot)) {
      return null;
    }
    return (await isExecutable(command)) ? command : null;
  }
  if (command.includes("/") || command.includes("\\")) {
    if (!allowWorkspaceBin || !preferWorkspaceBin) return null;
    const target = resolve(workspaceRoot, command);
    return (await isExecutable(target)) ? target : null;
  }
  const names = executableNames(command, ambient);
  const pathDirs = directoriesOnPath(ambient.PATH).filter(
    (dir) =>
      allowWorkspaceBin ||
      (isAbsolute(dir) && !isInsideWorkspace(dir, workspaceRoot)),
  );
  const pathHit = await firstExecutable(pathDirs, names);
  if (pathHit) return pathHit;
  if (!preferWorkspaceBin) return null;
  return firstExecutable([join(workspaceRoot, "node_modules", ".bin")], names);
}

async function firstExecutable(
  directories: readonly string[],
  names: readonly string[],
): Promise<string | null> {
  for (const directory of new Set(directories)) {
    for (const name of names) {
      const candidate = join(directory, name);
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

/** Windows 的可执行名带扩展；其他平台保持原名。 */
function executableNames(
  command: string,
  ambient: NodeJS.ProcessEnv,
): string[] {
  if (process.platform !== "win32") return [command];
  const extensions = (ambient.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean);
  return [command, ...extensions.map((extension) => `${command}${extension}`)];
}

function directoriesOnPath(pathValue: string | undefined): string[] {
  if (!pathValue) return [];
  return pathValue
    .split(delimiter)
    .map((directory) => directory.trim())
    .filter(Boolean);
}

/**
 * 探测过程把「文件不存在、不可执行」当作正常的未命中结果；
 * 只有权限之外的读取错误会继续向上抛出。
 */
async function isExecutable(path: string): Promise<boolean> {
  try {
    const metadata = await stat(path);
    if (!metadata.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      (error.code === "ENOENT" ||
        error.code === "ENOTDIR" ||
        error.code === "EACCES")
    )
      return false;
    throw error;
  }
}

/** 语言服务器进程的启动规格；Windows 上批处理脚本经 cmd.exe 转接。 */
export interface LanguageServerSpawnSpec {
  command: string;
  args: string[];
  /** 自行拼好命令行时置真，避免 Node 再次加引号破坏 cmd.exe 的 `/c` 解析。 */
  windowsVerbatimArguments: boolean;
}

/**
 * 构造启动规格：Windows 上解析到 `.cmd` / `.bat`（npm 安装的语言服务器）时
 * 不能直接 spawn，必须经 `cmd.exe /d /s /c` 调用；其余平台原样启动。
 */
export function languageServerSpawnSpec(
  executable: string,
  args: readonly string[],
  platform: NodeJS.Platform = process.platform,
  ambient: NodeJS.ProcessEnv = process.env,
): LanguageServerSpawnSpec {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(executable))
    return {
      command: executable,
      args: [...args],
      windowsVerbatimArguments: false,
    };
  const commandLine = [executable, ...args].map(quoteWindowsArgument).join(" ");
  return {
    command: ambient.ComSpec ?? "cmd.exe",
    // /d 跳过 AutoRun，/s 明确引号规则，/c 执行整条命令行。
    args: ["/d", "/s", "/c", `"${commandLine}"`],
    windowsVerbatimArguments: true,
  };
}

/**
 * Windows 命令行参数引号：空白、引号与 cmd.exe 元字符会改变参数边界，
 * 需要整段加引号并转义内部引号；普通参数保持原样。
 */
function quoteWindowsArgument(value: string): string {
  if (value !== "" && !/[\s"&|<>^()%!]/.test(value)) return value;
  const escaped = value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1");
  return `"${escaped}"`;
}

/** Windows 强制回收进程树：连同语言服务器派生的 helper 一起终止。 */
export function windowsProcessTreeKillArgs(pid: number): string[] {
  return ["/pid", String(pid), "/T", "/F"];
}

/**
 * 把注册项渲染成缺失提示：告诉模型缺哪个程序、怎么安装，而不是静默失败。
 * 同一 provider 的多个候选程序都列出来，方便用户选择已熟悉的实现。
 */
export function missingLanguageServerMessage(
  provider: LspServerProvider,
): string {
  const names = provider.commands
    .map((command) => command.command)
    .join(" 或 ");
  const hints = provider.commands
    .map((command) => `- ${command.command}：${command.installHint}`)
    .join("\n");
  return [
    `本机没有找到用于 ${provider.displayName} 的语言服务器（${names}）。`,
    "安装方法：",
    hints,
    "安装后重新发起调用；也可以改用 Read、Grep 或 Glob 直接检索代码。",
  ].join("\n");
}
