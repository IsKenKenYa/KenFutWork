import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  cp,
  lstat,
  mkdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import {
  AGENT_GOVERNANCE_DEFAULTS,
  type CompatReport,
  createPluginIconResourceReference,
  type InstalledPlugin,
  installedPluginSchema,
  PLUGIN_UI_SLOTS,
  type PluginBundleManifest,
  type PluginExportArtifact,
  type PluginMarketEntry,
  type PluginThemeContribution,
  type PluginUiSlot,
} from "@kenfutwork/shared";
import { z } from "zod";

import type { ToolRegistry } from "../../kernel/types.js";
import { type BundleFiles, buildBundleManifest } from "./bundle-manifest.js";
import { fetchBundleFiles, type ScopedBundleSource } from "./bundle-source.js";
import {
  type CompatCommandContribution,
  CompatLoadError,
  type CompatLoadResult,
  loadCompatPlugin,
} from "./compat-context.js";
import { validateBundleFiles } from "./compat-validator.js";
import {
  describeBundleFiles,
  readBundleSkills,
} from "./package-description.js";
import { loadPiExtension } from "./pi-compat-adapter.js";
import {
  defaultPluginCardLimits,
  type PluginCardLimits,
  truncatePluginCards,
} from "./plugin-cards.js";
import {
  type PluginAgentContribution,
  type PluginCommandContribution,
  type PluginCommandExecutionContext,
  type PluginHookContribution,
  type PluginMcpServerContribution,
  readPluginContributions,
} from "./plugin-contributions.js";
import {
  exportPluginBundle,
  type PluginExportSpec,
} from "./plugin-exporter.js";
import type { PluginStorage } from "./plugin-storage.js";
import type {
  PluginStateChangedEvent,
  PluginStateRevokingEvent,
} from "./state-lifecycle.js";

/**
 * 插件注册表服务：安装 / 卸载 / 启停 / 导入校验 / 导出。
 *
 * 存储选型：插件**代码**是机器本地的（要落盘才能 `import()`），其安装态因此也是
 * 机器本地的——落在 `pluginsDir` 下的状态文件里，而不是数据库表。桌面端每台机器
 * 的插件集合本就不同，用共享表建模是错的；自托管形态下插件由运维在实例上安装，
 * 同样是实例级。改这个选型前先想清楚「谁的插件」这个问题。
 *
 * 安装事务：先门禁、后落盘、再装载；装载失败回滚落盘。**门禁不通过则一个字节都不写**。
 */

/** 静态资源体积上限（面板页面/样式够用；挡住误托管的打包产物）。 */
const MAX_ASSET_BYTES = 2 * 1024 * 1024;

/** 按扩展名给 content-type（够面板用；未知一律 octet-stream 由浏览器下载）。 */
function contentTypeOf(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const table: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
  };
  return table[ext] ?? "application/octet-stream";
}

export interface PluginCatalogEntry {
  name: string;
  title: string;
  description: string;
  /** 市场分类（chips 用它分组；缺省归「其他」）。 */
  category?: string;
  /** 该内置插件需要的能力（导出为 bundle 时写入能力声明） */
  capabilities?: readonly string[];
}

/** 随应用自带的 bundle（启动时从自带插件目录整体读入内存）。 */
export interface BundledBundle {
  /** 安装后的注册表 id（`local__<包名>`，与本地目录安装同 id，可无缝升级） */
  id: string;
  name: string;
  files: Record<string, string>;
  manifest: PluginBundleManifest;
  report: CompatReport;
}

export interface PluginRegistryDeps {
  /**
   * 是否允许第三方插件（来自部署形态；云端默认 false）。
   * false 时 `install()` 直接拒绝、`restore()` 不装载既有第三方插件——
   * 这是能力开关，不是 UI 提示。
   */
  allowThirdParty?: boolean;
  pluginsDir: string;
  tools: ToolRegistry;
  subscribe: (
    event: string,
    listener: (payload: unknown, next?: unknown) => unknown,
  ) => () => void;
  hostNodeMajor: number;
  /** 内置插件目录（市场展示 + 导出用） */
  builtinCatalog: readonly PluginCatalogEntry[];
  /**
   * 随应用自带的第三方形态 bundle（如米家插件）：市场里直接列出、点「安装」即装，
   * 不需要用户找来源链接；不装就不生效。与 builtinCatalog（内核自身能力，恒可用）不同。
   */
  bundledBundles?: readonly BundledBundle[];
  /**
   * 插件存储（能力 `storage`）：插件**数据**的唯一落点。
   *
   * 与「插件代码/安装态落在 pluginsDir」是两回事——代码和安装态是机器本地的
   * （见文件头注释），而插件数据挂在「工作区」上，必须走 DB 与工作区隔离缝。
   */
  storage: PluginStorage;
  /** 可信宿主消费者先停止派发、等待资源退出，成功后才变更安装态。 */
  onStateRevoking?(event: PluginStateRevokingEvent): void | Promise<void>;
  /** 状态写入后的同步通知；通知异常不回滚或伪装已提交的状态。 */
  afterStateChanged?(event: PluginStateChangedEvent): void;
  /** GitHub token（可选，提升匿名速率上限） */
  githubToken?: string;
  /**
   * 本机服务实例 id：插件声明 `auto-init` 私有路由时，安装成功后由宿主以该实例
   * 身份预热一次。插件 `apply(ctx)` 拿不到实例上下文，触发点只能由宿主补
   * （见 `specs/ha-zero-config.md`）。
   */
  serviceInstanceId?(): Promise<string>;
  logger?: {
    info(message: string, ...rest: unknown[]): void;
    warn(message: string, ...rest: unknown[]): void;
  };
}

/** 运行时注册的路由/UI 入口的宽松入参（兼容层已做字段校验，这里只收窄类型）。 */
type CompatRouteLike = {
  method?: "GET" | "POST";
  path: string;
  public?: boolean;
  handler: (request: {
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
    headers: Record<string, string | undefined>;
    instanceId?: string | undefined;
  }) => unknown | Promise<unknown>;
};
type CompatUiLike = {
  id?: string;
  title: string;
  slot?: string;
  url: string;
  icon?: string | null;
};

/** 插件贡献物（提示段 / 路由 / UI 入口 / 运行时命令）——卸载或停用时一并收回。 */
interface PluginContributions {
  promptFragments: Array<{ pluginId: string; id: string; text: string }>;
  commands: PluginCommandContribution[];
  routes: Array<{
    pluginId: string;
    method: "GET" | "POST";
    path: string;
    publicRoute: boolean;
    handler: (request: {
      method: string;
      path: string;
      query: Record<string, string>;
      body: unknown;
      headers: Record<string, string | undefined>;
      instanceId?: string | undefined;
    }) => unknown | Promise<unknown>;
  }>;
  ui: Array<{
    pluginId: string;
    id: string;
    title: string;
    slot: string;
    url: string;
    icon: string | null;
  }>;
}

export type PluginCommandOutcome = {
  pluginId: string;
  pluginName: string;
  name: string;
  /** 处理器返回的模型输入文本；空字符串表示没有输出（改用声明提示词）。 */
  text: string;
};

export type PluginCommandErrorCode =
  | "invalid_request"
  | "command_ambiguous"
  | "command_failed"
  | "command_timeout";

/** 插件命令执行错误：与安装/路由错误的码集分开，不混进 HTTP 错误码枚举。 */
export class PluginCommandError extends Error {
  constructor(
    message: string,
    readonly code: PluginCommandErrorCode,
  ) {
    super(message);
    this.name = "PluginCommandError";
  }
}

/**
 * 插件命令执行头尾：超时与取消的观察点。
 */
const COMMAND_TIMEOUT_MS = AGENT_GOVERNANCE_DEFAULTS.executeTimeoutMs;

/**
 * 命令处理器返回值 → 模型输入文本。兼容 Pi 生态的几种形状：
 * 裸字符串、`{ text }`、`{ prompt }`、`{ message }`。其它形状按空输出处理，
 * 不把对象 `JSON.stringify` 成一段模型看不懂的文本。
 */
function pluginCommandText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (value === null || typeof value !== "object") return "";
  const record = value as Record<string, unknown>;
  for (const key of ["text", "prompt", "message"] as const) {
    const candidate = record[key];
    if (typeof candidate === "string" && candidate.trim())
      return candidate.trim();
  }
  return "";
}

/**
 * 按 `插件id:命令名`、唯一命令名或唯一插件 id 定位命令。
 * 重名即拒绝并要求显式寻址——静默选第一条会让用户执行到另一个插件的命令。
 */
function findPluginCommand(
  commands: readonly PluginCommandContribution[],
  target: string,
): PluginCommandContribution | null {
  const value = target.trim();
  if (!value)
    throw new PluginCommandError("插件命令名不能为空。", "invalid_request");
  const qualified = commands.filter(
    (command) => `${command.pluginId}:${command.name}` === value,
  );
  if (qualified.length === 1) return qualified[0] ?? null;
  const byName = commands.filter(
    (command) => command.name.toLowerCase() === value.toLowerCase(),
  );
  if (byName.length > 1)
    throw new PluginCommandError(
      `命令 ${value} 同时来自多个插件（${byName
        .map((command) => command.pluginId)
        .join("、")}），请用 插件id:命令名 指定。`,
      "command_ambiguous",
    );
  if (byName.length === 1) return byName[0] ?? null;
  const byPlugin = commands.filter((command) => command.pluginId === value);
  if (byPlugin.length > 1)
    throw new PluginCommandError(
      `插件 ${value} 有多个命令（${byPlugin
        .map((command) => command.name)
        .join("、")}），请用 插件id:命令名 指定。`,
      "command_ambiguous",
    );
  if (byPlugin.length === 1) return byPlugin[0] ?? null;
  return null;
}

export interface PluginRouteDispatchResult {
  status: number;
  /** JSON 可序列化的 body，或字符串（插件可返回 HTML 文本）。 */
  body: unknown;
  headers?: Record<string, string>;
}

export interface PluginRegistryService {
  /** 已安装包技能与真实启用态；读取不依赖Project，不包含未安装发行包。 */
  readSkillPackages(mode?: "code" | "design"): Promise<
    Array<{
      pluginId: string;
      pluginName: string;
      enabled: boolean;
      version: string;
      skills: ReturnType<typeof readBundleSkills>;
    }>
  >;
  list(limits?: PluginCardLimits): Promise<PluginMarketEntry[]>;
  /** 启用插件贡献的 MCP server（文件声明，只读）。 */
  listMcpServers(
    mode?: "code" | "design",
  ): Promise<PluginMcpServerContribution[]>;
  /** 启用插件贡献的斜杠命令（`commands/*.md` 与 Pi `registerCommand`）。 */
  listCommands(mode?: "code" | "design"): Promise<PluginCommandContribution[]>;
  /**
   * 执行插件命令的代码处理器（Pi `registerCommand` 的 handler）。
   *
   * - `pluginIdOrCommandName` 接受 `插件id:命令名`、唯一命令名或只含一条命令的插件 id；
   * - 返回 null 表示该命令只有声明提示词（调用方改走提示词展开）；
   * - 超时、处理器抛错与重名歧义都抛可读错误，不静默吞掉。
   */
  executePluginCommand(
    pluginIdOrCommandName: string,
    args: string,
    execCtx?: PluginCommandExecutionContext & { timeoutMs?: number },
  ): Promise<PluginCommandOutcome | null>;
  /** 启用插件贡献的子代理定义（Claude Code `agents/*.md`）。 */
  listAgentDefinitions(
    mode?: "code" | "design",
  ): Promise<PluginAgentContribution[]>;
  /** 启用插件贡献的会话钩子（`hooks/hooks.json` 的 SessionStart → turn-start）。 */
  listHooks(mode?: "code" | "design"): Promise<PluginHookContribution[]>;
  /** 机器包库存读面；可安装bundle与profile feature分开，安装态仍由本registry持有。 */
  readPackageInventory(): Promise<{
    rootPath: string;
    bundled: Array<Pick<BundledBundle, "id" | "name" | "manifest" | "report">>;
    installed: Array<{ record: InstalledPlugin; rootPath: string }>;
  }>;
  /** 与库存同一来源的包内容描述；只读本机包文本，不解析远程来源或执行模块。 */
  readPackageDescription(
    id: string,
  ): Promise<ReturnType<typeof describeBundleFiles>>;
  inspect(input: { url: string; ref?: string | undefined }): Promise<{
    manifest: PluginBundleManifest;
    report: CompatReport;
  }>;
  /** 校验上传解压后的 bundle 文件集合（ZIP 安装）；不落盘不装载。 */
  inspectBundle(input: { files: BundleFiles; label: string }): {
    manifest: PluginBundleManifest;
    report: CompatReport;
  };
  install(input: {
    /** 来源链接（与 `builtin` 二选一） */
    url?: string | undefined;
    ref?: string | undefined;
    /** 自带 bundle 的包名（与 `url` 二选一） */
    builtin?: string | undefined;
    allowLifecycleScripts: boolean;
    localSource?: ScopedBundleSource;
    /** 重装时保留已停用状态；默认安装直接启用。 */
    activation?: "enable" | "preserve";
  }): Promise<{ installed: InstalledPlugin; report: CompatReport }>;
  /** 安装上传解压后的 bundle 文件集合（ZIP 安装）；与来源安装共用门禁与事务。 */
  installBundle(input: {
    files: BundleFiles;
    label: string;
    allowLifecycleScripts: boolean;
    /** 重装时保留已停用状态；默认安装直接启用。 */
    activation?: "enable" | "preserve";
  }): Promise<{ installed: InstalledPlugin; report: CompatReport }>;
  uninstall(id: string, options?: { removeCache?: boolean }): Promise<void>;
  /** 已启用插件贡献的提示段（按装载顺序）。 */
  listPromptFragments(): string[];
  /** 已启用插件贡献的 UI 入口。 */
  listUiEntries(): Array<{
    pluginId: string;
    id: string;
    title: string;
    slot: string;
    url: string;
    icon: string | null;
  }>;
  /** 已启用插件通过 kenfutwork.themes 贡献的主题包。 */
  listThemes(): Promise<PluginThemeContribution[]>;
  /** 路由派发：找不到（未启用/未注册/路径不匹配）返回 undefined。 */
  dispatchRoute(input: {
    pluginId: string;
    method: string;
    path: string;
    query: Record<string, string>;
    body: unknown;
    headers: Record<string, string | undefined>;
    isAuthenticated: boolean;
    /** 客户端断连时触发中止，供流式路由清理会话。 */
    signal?: AbortSignal | undefined;
    /** 调用者所属工作区（未登录时为 undefined）：插件 `ctx.storage` 的显式入参。 */
    instanceId?: string | undefined;
  }): Promise<PluginRouteDispatchResult | undefined>;
  /**
   * 读插件 bundle 里的静态资源（`/api/plugins/<id>/assets/…`）。
   *
   * 只在清单声明 `kenfutwork.assets === true` 时开放；只读、防路径穿越、限体积、
   * 拒绝 `node_modules` 与点文件。返回 undefined = 不存在 / 未开放（路由层转 404）。
   */
  readAsset(input: {
    pluginId: string;
    relativePath: string;
  }): Promise<{ content: Buffer; contentType: string } | undefined>;
  /** 该路由是否声明为公开（未注册时 undefined —— 由调用方决定鉴权口径）。 */
  routeVisibility(input: {
    pluginId: string;
    method: string;
    path: string;
  }): "public" | "private" | undefined;
  setEnabled(id: string, enabled: boolean): Promise<InstalledPlugin>;
  exportPlugin(
    name: string,
    format: "dsh" | "kenfutwork",
  ): PluginExportArtifact;
  /** 启动时装载全部 enabled 的已安装插件（单个失败不阻断启动）。 */
  restore(): Promise<void>;
  /** kernel 关闭时卸载全部已装载插件（释放工具与副作用）。 */
  shutdown(): Promise<void>;
}

export class PluginRegistryError extends Error {
  constructor(
    message: string,
    readonly code:
      | "plugin_not_found"
      | "system_plugin"
      | "install_failed"
      | "not_installed"
      | "invalid_request",
    readonly report?: CompatReport,
  ) {
    super(message);
    this.name = "PluginRegistryError";
  }
}

/** 内置插件的系统集合：与 kernel 装配强绑定，不允许卸载。 */
export const SYSTEM_PLUGIN_NAMES = new Set([
  "model-providers",
  "agent-runs",
  "permissions",
  "canvas",
]);

interface RegistryState {
  version: 1;
  /** id → 安装记录（manifest + 报告 + 来源） */
  installed: InstalledPlugin[];
}

function sanitizeId(raw: string): string {
  return (
    raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-._]+|[-._]+$/g, "") || "plugin"
  );
}

/** 需要装载的模块入口清单：Pi 可多入口，其余格式只有一个或零个。 */
function entriesOf(manifest: PluginBundleManifest): string[] {
  return manifest.format === "pi"
    ? manifest.piExtensions
    : manifest.entry
      ? [manifest.entry]
      : [];
}

/**
 * 校验失败时清单可能根本解析不出来（缺 package.json 等），
 * 但 UI 仍要展示「这是哪个来源、为什么不行」，故构造占位清单。
 */
function manifestOrPlaceholder(
  files: BundleFiles,
  fallbackName: string,
  report: CompatReport,
): PluginBundleManifest {
  try {
    return buildBundleManifest(files).manifest;
  } catch {
    return {
      name: fallbackName,
      version: "0.0.0",
      title: null,
      description: "",
      category: null,
      license: null,
      repositoryUrl: null,
      homepage: null,
      format: report.format,
      patchPath: null,
      entry: null,
      piExtensions: [],
      agents: [],
      requiredCapabilities: [],
      scope: null,
      enginesNode: null,
      hasClientUi: false,
      ui: [],
      cards: [],
      themes: [],
      assets: false,
      icon: null,
      lifecycleScripts: [],
      dshBaseDependencies: [],
      hasNativeBuild: false,
      dependencies: {},
      peerDependencies: {},
    };
  }
}

export function createPluginRegistryService(
  deps: PluginRegistryDeps,
): PluginRegistryService {
  const log = deps.logger ?? {
    info: (message: string, ...rest: unknown[]) =>
      console.log(message, ...rest),
    warn: (message: string, ...rest: unknown[]) =>
      console.warn(message, ...rest),
  };
  // 目录、安装、恢复和资产寻址使用安装器的同一ID规则，不保留调试数据别名。
  const bundledBundles = (deps.bundledBundles ?? []).map((bundle) => ({
    ...bundle,
    id: sanitizeId(bundle.id),
  }));
  const statePath = path.join(deps.pluginsDir, "installed.json");
  /** 已装载插件的卸载句柄（id → dispose） */
  const loaded = new Map<string, CompatLoadResult>();
  const bundledIds = new Set(bundledBundles.map((bundle) => bundle.id));
  function canLoadInstalledPackage(record: InstalledPlugin): boolean {
    return (
      deps.allowThirdParty !== false ||
      (record.source === "builtin" && bundledIds.has(record.id))
    );
  }
  /**
   * 已安装记录的进程内索引（id → 记录）。
   * 存在的理由：导出是同步 API（HTTP 侧不该为拿清单再读一次盘），
   * 且 UI 用的是**插件名**而非注册表 id，解析需要内存这份索引。
   */
  const records = new Map<string, InstalledPlugin>();
  // 撤销失败并不等于插件仍可执行；明确启用须重新确认资源退出。
  const pendingRevocations = new Set<string>();
  const rollbackDirectories = new Map<string, string>();

  function notifyStateChanged(event: PluginStateChangedEvent): void {
    try {
      deps.afterStateChanged?.(event);
    } catch (error) {
      log.warn("[plugins] 安装态已提交，但生命周期通知失败：", error);
    }
  }

  async function readState(): Promise<RegistryState> {
    let raw: string;
    try {
      raw = await readFile(statePath, "utf8");
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return { version: 1, installed: [] };
      throw error;
    }
    try {
      return z
        .object({
          version: z.literal(1),
          installed: z.array(installedPluginSchema),
        })
        .parse(JSON.parse(raw));
    } catch {
      // 库存损坏属于宿主存储错误，不能伪装为空清单或原RPC请求的400。
      throw new Error("本机插件库存损坏，请修复 installed.json 后重试");
    }
  }

  async function writeState(state: RegistryState): Promise<void> {
    await mkdir(deps.pluginsDir, { recursive: true });
    const temporary = `${statePath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      await rename(temporary, statePath);
    } finally {
      await rm(temporary, { force: true });
    }
  }

  // 单个宿主的所有写入口共享库存事务，HTTP/Code/工具调用不能各自持有旧快照覆盖。
  let mutationTail = Promise.resolve();
  let closing = false;
  let shutdownTask: Promise<void> | null = null;
  function serializeMutation<T>(operation: () => Promise<T>): Promise<T> {
    if (closing)
      return Promise.reject(new Error("插件宿主正在关闭，拒绝新的包变更"));
    const result = mutationTail.then(operation);
    mutationTail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function bundleDirOf(id: string): string {
    return path.join(deps.pluginsDir, id);
  }

  /**
   * 插件运行副本根 + 按（插件 id, installedAt）定位快照目录。
   *
   * **为什么 import 不直接用落盘目录**：dev 服务端跑在 `node --watch` 下，它把
   * import 过的每个文件都加入监视；bundle 就地 import 后，「卸载 = rm 落盘目录 =
   * 删被监视文件 = dev 服务端重启」，正在跑的 agent run 全部中断（2026-10-07 真机
   * 复现）。因此装载前把 bundle 拷进系统临时目录再 import：
   * - 卸载只删落盘目录，**永不删快照**——同进程内 import 过的快照一旦删除同样触发
   *   重启，所以快照只增不删，残留由 OS 清理 tmp；
   * - 快照按 installedAt 隔离：重装必然拿到新时间戳 → 新目录，重载旧记录复用旧快照。
   */
  const pluginRuntimeRoot = path.join(tmpdir(), "kenfutwork-plugin-runtime");

  function bundleRuntimeDirOf(id: string, installedAt: string): string {
    return path.join(
      pluginRuntimeRoot,
      `${id}-${encodeURIComponent(installedAt)}`,
    );
  }

  async function snapshotBundleForImport(
    record: InstalledPlugin,
  ): Promise<string> {
    const target = bundleRuntimeDirOf(record.id, record.installedAt);
    if (existsSync(target)) return target;
    const staging = `${target}.staging-${process.pid}`;
    await rm(staging, { recursive: true, force: true });
    await mkdir(path.dirname(staging), { recursive: true });
    await cp(bundleDirOf(record.id), staging, { recursive: true });
    await rm(target, { recursive: true, force: true });
    await cp(staging, target, { recursive: true });
    await rm(staging, { recursive: true, force: true });
    return target;
  }

  async function writeBundleFiles(
    id: string,
    files: Record<string, string>,
  ): Promise<string> {
    const dir = bundleDirOf(id);
    await rm(dir, { recursive: true, force: true });
    for (const [relative, content] of Object.entries(files)) {
      // 防目录穿越：先把 Windows 分隔符统一成 `/`，再做路径归一化——顺序反了
      // 会把 `foo\..\..\evil` 当成普通文件名放行（归一化时它还不是路径）。
      const normalized = path.posix.normalize(relative.replace(/\\/g, "/"));
      if (
        !normalized ||
        normalized === "." ||
        path.posix.isAbsolute(normalized) ||
        /^[A-Za-z]:/u.test(normalized) ||
        normalized.split("/").includes("..")
      ) {
        throw new PluginRegistryError(
          `bundle 包含非法路径：${relative}`,
          "install_failed",
        );
      }
      const target = path.join(dir, normalized);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, content, "utf8");
    }
    return dir;
  }

  async function loadInstalledPlugin(
    record: InstalledPlugin,
  ): Promise<CompatLoadResult | undefined> {
    if (loaded.has(record.id)) return loaded.get(record.id);
    // Pi 包可以带多个扩展脚本；其余生态只有一个入口。
    const entries = entriesOf(record.manifest);
    if (entries.length === 0) {
      // 纯声明式插件（Claude Code / 资源型 Pi 包）：没有可装载模块，
      // 技能/命令/子代理/钩子/MCP 全部由贡献层从文件读取；仍记一个空句柄，
      // 让安装、启用与重启装载都把「已可用」如实表达（而不是报装载失败）。
      log.info(`[plugins] ${record.id} 未声明入口模块，按声明式插件装载。`);
      const declarative: CompatLoadResult = {
        pluginName: record.name,
        toolNames: [],
        dispose: async () => {},
      };
      loaded.set(record.id, declarative);
      return declarative;
    }
    const runtimeDir = await snapshotBundleForImport(record);
    const loadDeps = {
      tools: deps.tools,
      subscribe: deps.subscribe,
      label: record.id,
      commands: (command: CompatCommandContribution) => {
        const entry: PluginCommandContribution = {
          pluginId: record.id,
          pluginName: record.name,
          name: command.name,
          description: command.description,
          prompt: command.prompt,
          // handler 随命令一起记账：卸载/停用后命令从 contributions 中移除，
          // 处理器即不可再被 `executePluginCommand` 找到。
          ...(command.execute ? { execute: command.execute } : {}),
        };
        contributions.commands.push(entry);
        return () => {
          contributions.commands = contributions.commands.filter(
            (item) => item !== entry,
          );
        };
      },
      // 贡献物统一记账：提示段进 system prompt、路由挂 /api/plugins/<id>/、UI 入口给前端
      promptFragments: (fragment: { id?: string; text: string }) => {
        const fragmentId =
          fragment.id ??
          `${record.id}:${contributions.promptFragments.length + 1}`;
        const entry = {
          pluginId: record.id,
          id: fragmentId,
          text: fragment.text,
        };
        contributions.promptFragments.push(entry);
        return () => {
          contributions.promptFragments = contributions.promptFragments.filter(
            (item) => item !== entry,
          );
        };
      },
      routes: (spec: CompatRouteLike) => {
        const entry = {
          pluginId: record.id,
          method: spec.method ?? ("GET" as const),
          path: spec.path.replace(/^\/+/, ""),
          publicRoute: spec.public ?? false,
          handler: spec.handler,
        };
        contributions.routes.push(entry);
        return () => {
          contributions.routes = contributions.routes.filter(
            (item) => item !== entry,
          );
        };
      },
      ui: (entry: CompatUiLike) => {
        // 运行时注册的槽位同样收窄到四个（清单侧已由 schema 收窄，这里防插件写错）。
        const slot = (PLUGIN_UI_SLOTS as readonly string[]).includes(
          entry.slot ?? "",
        )
          ? (entry.slot as PluginUiSlot)
          : "sidebar";
        const item = {
          pluginId: record.id,
          id:
            typeof entry.id === "string" && entry.id
              ? entry.id
              : `${record.id}-panel`,
          title: entry.title,
          slot,
          url: entry.url,
          icon:
            typeof entry.icon === "string" && entry.icon ? entry.icon : null,
        };
        contributions.ui.push(item);
        return () => {
          contributions.ui = contributions.ui.filter((row) => row !== item);
        };
      },
      // 存储：调用方（插件的路由/工具）显式传工作区，这里只把 pluginId 绑上，
      // 插件拿不到「换个插件 id 读写别人数据」的口子。
      storage: {
        get: (instanceId: string, key: string) =>
          deps.storage.get(instanceId, record.id, key),
        set: (instanceId: string, key: string, value: string) =>
          deps.storage.set(instanceId, record.id, key, value),
        remove: (instanceId: string, key: string) =>
          deps.storage.remove(instanceId, record.id, key),
        keys: (instanceId: string) => deps.storage.keys(instanceId, record.id),
      },
    };
    const loadedEntries: CompatLoadResult[] = [];
    try {
      const resolvedRuntimeRoot = path.resolve(runtimeDir);
      for (const entry of entries) {
        const normalizedEntry = path.posix.normalize(
          entry.replace(/^\.\//, ""),
        );
        const entryPath = path.resolve(resolvedRuntimeRoot, normalizedEntry);
        const rel = path.relative(resolvedRuntimeRoot, entryPath);
        if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
          throw new CompatLoadError(
            `插件入口路径越界：${entry}`,
            "not_a_plugin",
          );
        }
        // 查询串绕过 ESM 模块缓存：重装同一路径必须拿到新代码
        const moduleUrl = `${pathToFileURL(entryPath).href}?v=${encodeURIComponent(`${record.installedAt}:${normalizedEntry}`)}`;
        const namespace: unknown = await import(/* @vite-ignore */ moduleUrl);
        const result =
          record.manifest.format === "pi"
            ? await loadPiExtension(namespace, loadDeps)
            : await loadCompatPlugin(namespace, loadDeps);
        loadedEntries.push(result);
      }
    } catch (error) {
      // 部分入口装载成功后失败：先把已装载的入口全部释放，不留孤儿注册。
      for (const entry of loadedEntries) {
        await entry.dispose().catch((disposeError: unknown) => {
          log.warn(`[plugins] ${record.id} 回滚清理失败：`, disposeError);
        });
      }
      const message =
        error instanceof CompatLoadError
          ? `${error.reason}: ${error.message}`
          : error instanceof Error
            ? error.message
            : String(error);
      log.warn(`[plugins] ${record.id} 装载失败：${message}`);
      return undefined;
    }
    const result: CompatLoadResult = {
      pluginName: loadedEntries[0]?.pluginName ?? record.name,
      toolNames: loadedEntries.flatMap((item) => item.toolNames),
      dispose: async () => {
        const failures: unknown[] = [];
        for (const item of loadedEntries) {
          try {
            await item.dispose();
          } catch (error) {
            failures.push(error);
          }
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, "插件入口卸载未全部完成");
        }
      },
    };
    loaded.set(record.id, result);
    log.info(
      `[plugins] ${record.id} 已装载，注册 ${result.toolNames.length} 个工具：${result.toolNames.join(", ") || "无"}`,
    );
    return result;
  }

  /** 贡献物记账（每插件一组；卸载/停用时按 pluginId 收回）。 */
  const contributions: PluginContributions = {
    promptFragments: [],
    routes: [],
    ui: [],
    commands: [],
  };

  function dropContributions(pluginId: string): void {
    contributions.promptFragments = contributions.promptFragments.filter(
      (item) => item.pluginId !== pluginId,
    );
    contributions.routes = contributions.routes.filter(
      (item) => item.pluginId !== pluginId,
    );
    contributions.ui = contributions.ui.filter(
      (item) => item.pluginId !== pluginId,
    );
    contributions.commands = contributions.commands.filter(
      (item) => item.pluginId !== pluginId,
    );
  }

  async function unloadPlugin(id: string): Promise<void> {
    const handle = loaded.get(id);
    if (!handle) return;
    try {
      await handle.dispose();
    } catch (error) {
      log.warn(`[plugins] ${id} 卸载清理失败：`, error);
      throw error;
    }
    dropContributions(id);
    loaded.delete(id);
  }

  async function revokeAndUnload(
    event: PluginStateRevokingEvent,
  ): Promise<void> {
    pendingRevocations.add(event.previous.id);
    await deps.onStateRevoking?.(event);
    await unloadPlugin(event.previous.id);
  }

  /** 只在卸载成功后还原旧文件；失败时保留备份与撤销屏障供显式重试。 */
  async function restoreBundleDirectory(id: string): Promise<void> {
    const backup = rollbackDirectories.get(id);
    if (!backup) return;
    await rm(bundleDirOf(id), { recursive: true, force: true });
    await rename(backup, bundleDirOf(id));
    rollbackDirectories.delete(id);
  }

  async function rollbackFailedInstallation(input: {
    record: InstalledPlugin;
    previous: InstalledPlugin | undefined;
    state: RegistryState;
    error: unknown;
  }): Promise<void> {
    const { record, previous, state, error } = input;
    try {
      await unloadPlugin(record.id);
      if (!previous) {
        await rm(bundleDirOf(record.id), { recursive: true, force: true });
        records.delete(record.id);
        return;
      }
      await restoreBundleDirectory(record.id);
      await writeState(state);
      records.set(record.id, previous);
      if (previous.enabled && !(await loadInstalledPlugin(previous)))
        throw new Error(`旧插件装载失败：${previous.name}`);
      pendingRevocations.delete(record.id);
      notifyStateChanged({
        reason: "restore",
        previous: record,
        current: previous,
      });
    } catch (restoreError) {
      pendingRevocations.add(record.id);
      let failure = restoreError;
      if (previous) {
        const disabled = { ...previous, enabled: false };
        records.set(record.id, disabled);
        try {
          await writeState({
            version: 1,
            installed: state.installed.map((item) =>
              item.id === record.id ? disabled : item,
            ),
          });
        } catch (stateError) {
          failure = new AggregateError(
            [restoreError, stateError],
            "旧版本恢复及停用态写入均失败",
          );
        }
      }
      throw new AggregateError(
        [error, failure],
        "插件安装失败且旧版本恢复未完成，保持停用；请修复后重新安装或启用。",
      );
    }
  }

  function inspectFiles(
    files: BundleFiles,
    label: string,
  ): { manifest: PluginBundleManifest; report: CompatReport } {
    const report = validateBundleFiles(files, {
      hostNodeMajor: deps.hostNodeMajor,
      allowLifecycleScripts: false,
      fallbackName: label,
    });
    return {
      manifest: manifestOrPlaceholder(files, label, report),
      report,
    };
  }

  function assertThirdPartyInstallAllowed(): void {
    if (deps.allowThirdParty !== false) return;
    throw new PluginRegistryError(
      "当前部署形态不允许安装第三方插件（云端的共享基础设施不执行租户代码；" +
        "如确需开启，请显式设置 KENFUTWORK_ALLOW_THIRD_PARTY_PLUGINS=true）。",
      "install_failed",
    );
  }

  /** 安装事务共用体：先门禁、后落盘、再装载；装载失败回滚落盘。 */
  async function installFromFiles(
    files: BundleFiles,
    options: {
      fallbackLabel: string;
      idOverride?: string;
      source: "url" | "builtin";
      repositoryUrl?: string | null;
      headSha?: string | null;
      allowLifecycleScripts: boolean;
      activation?: "enable" | "preserve";
    },
  ): Promise<{ installed: InstalledPlugin; report: CompatReport }> {
    const report = validateBundleFiles(files, {
      hostNodeMajor: deps.hostNodeMajor,
      allowLifecycleScripts: options.allowLifecycleScripts,
      fallbackName: options.fallbackLabel,
    });

    // 门禁在前：不通过则一个字节都不落盘
    if (!report.compatible) {
      throw new PluginRegistryError(
        `兼容性校验未通过，已阻止安装：${report.issues
          .filter((item) => item.severity === "blocker")
          .map((item) => item.message)
          .join("；")}`,
        "install_failed",
        report,
      );
    }

    const { manifest } = buildBundleManifest(files);

    const id = sanitizeId(options.idOverride ?? `local__${manifest.name}`);

    const state = await readState();
    const previous = state.installed.find((record) => record.id === id);
    /**
     * 同名但 id 不同的旧记录：自带 bundle 落 `bundled__<包名>`、本地目录安装落
     * `local__<包名>`，同一份 bundle 被两种来源各装一次就会**两份同时启用**——
     * 设置页出现两行一模一样的插件，UI 入口与贡献项也重复注册。
     * 同名只允许一份启用安装：这次安装按包名（不按 id 前缀猜）把另一份替换掉。
     * 替换不走卸载语义：不清插件私有存储，也不触发引擎 purge（卸载 flow 会删
     * Dify 容器/卷/镜像，那是用户显式卸载才该有的动作，不是内部去重）。
     */
    const sameNameTwins = state.installed.filter(
      (record) => record.id !== id && record.name === manifest.name,
    );
    const record: InstalledPlugin = {
      id,
      name: manifest.name,
      version: manifest.version,
      source: options.source,
      repositoryUrl: options.repositoryUrl ?? null,
      headSha: options.headSha ?? null,
      enabled:
        options.activation === "preserve" ? (previous?.enabled ?? true) : true,
      manifest,
      report,
      installedAt: new Date(
        Math.max(
          Date.now(),
          previous ? Date.parse(previous.installedAt) + 1 : 0,
        ),
      ).toISOString(),
    };

    if (previous) {
      await revokeAndUnload({
        reason: "replace",
        previous,
        current: record,
      });
      await restoreBundleDirectory(id);
    }

    try {
      if (previous) {
        const backup = `${bundleDirOf(id)}.rollback-${randomUUID()}`;
        await rename(bundleDirOf(id), backup);
        rollbackDirectories.set(id, backup);
      }
      await writeBundleFiles(id, files);
      const loadResult = record.enabled
        ? await loadInstalledPlugin(record)
        : undefined;
      // 纯声明式插件（Claude Code / 资源型 Pi 包）没有入口模块，不算装载失败。
      const expectsModule = entriesOf(manifest).length > 0;
      if (record.enabled && expectsModule && !loadResult)
        throw new PluginRegistryError(
          `插件装载失败：${manifest.name}`,
          "install_failed",
          report,
        );
      await writeState({
        version: 1,
        installed: [
          ...state.installed.filter(
            (item) =>
              item.id !== id &&
              !sameNameTwins.some((twin) => twin.id === item.id),
          ),
          record,
        ],
      });
    } catch (error) {
      await rollbackFailedInstallation({ record, previous, state, error });
      throw error;
    }

    records.set(id, record);
    pendingRevocations.delete(id);
    notifyStateChanged({
      reason: previous ? "replace" : "install",
      previous: previous ?? null,
      current: record,
    });
    const backup = rollbackDirectories.get(id);
    if (backup) {
      rollbackDirectories.delete(id);
      await rm(backup, { recursive: true, force: true }).catch(
        (error: unknown) => {
          log.warn("[plugins] 插件已安装，但旧版本备份清理失败：", error);
        },
      );
    }

    // 同名旧 id 收尾：先让新记录装载并广播，再撤销双胞胎的贡献物与快照目录。
    for (const twin of sameNameTwins) {
      await revokeAndUnload({
        reason: "replace",
        previous: twin,
        current: record,
      });
      records.delete(twin.id);
      pendingRevocations.delete(twin.id);
      await rm(bundleDirOf(twin.id), { recursive: true, force: true }).catch(
        (error: unknown) => {
          log.warn("[plugins] 同名旧安装已替换，但快照目录清理失败：", error);
        },
      );
      notifyStateChanged({
        reason: "uninstall",
        previous: twin,
        current: null,
      });
    }

    // 装上即触发：插件声明 `auto-init` 私有路由时，宿主以本机实例身份预热一次。
    // 预热失败不回滚安装态（插件装得上、接不接得上是两件事），但错误必须可见：
    // 面板首次访问 `GET config` 会再次走同一条初始化链路并抛出真实原因。
    await warmUpAutoInit(id);

    return { installed: record, report };
  }

  /**
   * 可选能力探测：插件注册了 `POST auto-init` 就等于声明「装完即可自动接入」。
   * 没有该路由的插件直接跳过，不需要改 manifest 契约。
   */
  async function warmUpAutoInit(pluginId: string): Promise<void> {
    if (!deps.serviceInstanceId) return;
    const instanceId = await deps.serviceInstanceId();
    const result = await service.dispatchRoute({
      pluginId,
      method: "POST",
      path: "auto-init",
      query: {},
      body: {},
      headers: {},
      isAuthenticated: true,
      instanceId,
    });
    if (!result) return;
    if (result.status >= 400) {
      deps.logger?.warn(
        `[plugins] ${pluginId} 自动初始化未完成：`,
        result.body,
      );
    }
  }

  const readPackageFiles = async (id: string) => {
    const state = await readState();
    const installed = state.installed.find((entry) => entry.id === id);
    if (installed) {
      const directory = bundleDirOf(id);
      const relative = path.relative(deps.pluginsDir, directory);
      if (
        relative.startsWith("..") ||
        path.isAbsolute(relative) ||
        !(await lstat(directory)).isDirectory()
      )
        throw new PluginRegistryError("插件包目录无效。", "invalid_request");
      return {
        files: (await fetchBundleFiles(directory)).files,
        manifest: installed.manifest,
      };
    }
    const bundled = bundledBundles.find((entry) => entry.id === id);
    if (!bundled)
      throw new PluginRegistryError("插件包不存在。", "plugin_not_found");
    return { files: bundled.files, manifest: bundled.manifest };
  };

  /** 已启用插件的声明式贡献快照；前后状态对比防并发安装读到半成品。 */
  async function readContributionRows(mode?: "code" | "design") {
    const before = await readState();
    const rows = await Promise.all(
      before.installed
        .filter(
          (record) =>
            record.enabled &&
            (!mode ||
              !record.manifest.scope ||
              record.manifest.scope === "shared" ||
              record.manifest.scope === mode),
        )
        .map(async (record) => ({
          record,
          contributions: readPluginContributions(
            (await readPackageFiles(record.id)).files,
            {
              pluginId: record.id,
              pluginName: record.name,
              pluginRoot: bundleDirOf(record.id),
            },
          ),
        })),
    );
    const after = await readState();
    return rows.filter(({ record }) =>
      after.installed.some(
        (item) =>
          item.id === record.id &&
          item.installedAt === record.installedAt &&
          item.enabled,
      ),
    );
  }

  const service: PluginRegistryService = {
    async readSkillPackages(mode) {
      const before = await readState();
      const packages = await Promise.all(
        before.installed
          .filter(
            (record) =>
              !mode ||
              !record.manifest.scope ||
              record.manifest.scope === "shared" ||
              record.manifest.scope === mode,
          )
          .map(async (record) => ({
            record,
            skills: readBundleSkills((await readPackageFiles(record.id)).files),
          })),
      );
      const after = await readState();
      return packages.flatMap(({ record, skills }) => {
        const current = after.installed.find(
          (item) =>
            item.id === record.id && item.installedAt === record.installedAt,
        );
        if (!current) return [];
        return [
          {
            pluginId: current.id,
            pluginName: current.name,
            enabled: current.enabled,
            version: current.manifest.version,
            skills,
          },
        ];
      });
    },
    async listMcpServers(mode) {
      const rows = await readContributionRows(mode);
      return rows.flatMap(({ contributions }) => contributions.mcpServers);
    },
    async listCommands(mode) {
      const rows = await readContributionRows(mode);
      const enabled = new Set(rows.map(({ record }) => record.id));
      return [
        ...rows.flatMap(({ contributions }) => contributions.commands),
        // 运行时注册（Pi `registerCommand`）与文件声明同一产物，同样按启用态过滤。
        ...contributions.commands.filter((command) =>
          enabled.has(command.pluginId),
        ),
      ];
    },
    async executePluginCommand(target, args, execCtx) {
      const command = findPluginCommand(contributions.commands, target);
      if (!command) return null;
      const handler = command.execute;
      // 文件声明的命令只有提示词，没有代码可执行。
      if (!handler) return null;
      const timeoutMs = execCtx?.timeoutMs ?? COMMAND_TIMEOUT_MS;
      const controller = new AbortController();
      const onAbort = () => controller.abort(execCtx?.signal?.reason);
      execCtx?.signal?.addEventListener("abort", onAbort, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      const execution = Promise.resolve().then(() =>
        handler(args, {
          ...(execCtx?.runId ? { runId: execCtx.runId } : {}),
          ...(execCtx?.threadId ? { threadId: execCtx.threadId } : {}),
          ...(execCtx?.instanceId ? { instanceId: execCtx.instanceId } : {}),
          signal: controller.signal,
        }),
      );
      // 超时后处理器可能继续尴尬地跑：给它的拒绝挂上旁路消费，不留未处理拒绝。
      execution.catch(() => {});
      const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          controller.abort(new Error("命令执行超时"));
          reject(
            new PluginCommandError(
              `插件命令 ${command.pluginId}:${command.name} 超过 ${timeoutMs} 毫秒未结束，已放弃本次执行。`,
              "command_timeout",
            ),
          );
        }, timeoutMs);
        timer.unref?.();
      });
      try {
        const raw = await Promise.race([execution, timeout]);
        return {
          pluginId: command.pluginId,
          pluginName: command.pluginName,
          name: command.name,
          text: pluginCommandText(raw),
        };
      } catch (error) {
        if (error instanceof PluginCommandError) throw error;
        throw new PluginCommandError(
          `插件命令 ${command.pluginId}:${command.name} 执行失败：${
            error instanceof Error ? error.message : String(error)
          }`,
          "command_failed",
        );
      } finally {
        if (timer) clearTimeout(timer);
        execCtx?.signal?.removeEventListener("abort", onAbort);
        if (timedOut) controller.abort();
      }
    },
    async listAgentDefinitions(mode) {
      const rows = await readContributionRows(mode);
      return rows.flatMap(({ contributions }) => contributions.agents);
    },
    async listHooks(mode) {
      const rows = await readContributionRows(mode);
      return rows.flatMap(({ contributions }) => contributions.hooks);
    },
    async readPackageInventory() {
      const state = await readState();
      return {
        rootPath: deps.pluginsDir,
        bundled: bundledBundles.map(({ id, name, manifest, report }) => ({
          id,
          name,
          manifest,
          report,
        })),
        installed: state.installed.map((record) => ({
          record,
          rootPath: bundleDirOf(record.id),
        })),
      };
    },
    async readPackageDescription(id) {
      const { files, manifest } = await readPackageFiles(id);
      return describeBundleFiles(files, manifest);
    },
    async list(limits = defaultPluginCardLimits()) {
      const state = await readState();
      const entries: PluginMarketEntry[] = deps.builtinCatalog.map((entry) => ({
        id: entry.name,
        name: entry.name,
        title: entry.title,
        description: entry.description,
        source: "builtin",
        repositoryUrl: null,
        headSha: null,
        installability: null,
        category: entry.category ?? null,
        system: SYSTEM_PLUGIN_NAMES.has(entry.name),
        installed: true,
        enabled: true,
        scope: null,
        // 系统插件不带 UI 入口（它们本来就有专门的界面）
        ui: [],
        cards: [],
        themes: [],
      }));

      for (const record of state.installed) {
        entries.push({
          id: record.id,
          name: record.name,
          title: record.manifest.title ?? record.name,
          description: record.manifest.description,
          source: record.source,
          repositoryUrl: record.repositoryUrl,
          headSha: record.headSha,
          installability: record.report.compatible ? "verified" : "failed",
          category: record.manifest.category ?? null,
          system: false,
          installed: true,
          enabled: record.enabled,
          scope: record.manifest.scope,
          // 停用即收回入口（侧栏不该出现点不开的插件）
          ui: record.enabled
            ? [
                ...new Map(
                  (
                    [
                      // 运行时贡献在前、清单声明在后：同一 id 以清单为准（它带 configurable）。
                      // 两条来源统一归一 configurable，保证市场输出恒有该字段。
                      ...contributions.ui
                        .filter((entry) => entry.pluginId === record.id)
                        .map(({ pluginId: _pluginId, ...entry }) => ({
                          configurable: false,
                          ...entry,
                          slot: (entry.slot ?? "sidebar") as PluginUiSlot,
                        })),
                      ...record.manifest.ui,
                    ] as Array<{
                      id: string;
                      title: string;
                      slot: PluginUiSlot;
                      url: string;
                      icon: string | null;
                      configurable: boolean;
                    }>
                  ).map((entry) => [entry.id, entry] as const),
                ).values(),
              ]
            : [],
          // 停用即收回卡片（与 UI 入口同口径）
          cards: record.enabled
            ? truncatePluginCards(record.manifest.cards, limits)
            : [],
          // 停用即收回主题包（与 UI/卡片同口径）
          themes: record.enabled ? record.manifest.themes : [],
        });
      }

      // 自带而未装的 bundle：市场里直接可装（点「安装」，无需找来源链接）
      const installedIds = new Set(state.installed.map((item) => item.id));
      for (const bundle of bundledBundles) {
        if (installedIds.has(bundle.id)) continue;
        entries.push({
          id: bundle.id,
          name: bundle.name,
          title: bundle.manifest.title ?? bundle.name,
          description: bundle.manifest.description,
          source: "builtin",
          repositoryUrl: null,
          headSha: null,
          installability: bundle.report.compatible ? "verified" : "failed",
          category: bundle.manifest.category ?? null,
          system: false,
          installed: false,
          enabled: false,
          scope: bundle.manifest.scope,
          ui: [],
          cards: [],
          themes: [],
        });
      }
      return entries;
    },

    async inspect(input) {
      const { files, origin } = await fetchBundleFiles(input.url, {
        ...(input.ref ? { ref: input.ref } : {}),
        ...(deps.githubToken ? { token: deps.githubToken } : {}),
      });
      return inspectFiles(files, origin.label);
    },

    inspectBundle(input) {
      return inspectFiles(input.files, input.label);
    },

    async install(input) {
      // 自带 bundle：与应用同发行的第一方代码，不走第三方开关
      if (input.builtin) {
        const bundled = bundledBundles.find(
          (item) => item.name === input.builtin,
        );
        if (!bundled) {
          throw new PluginRegistryError(
            `自带的插件不存在：${input.builtin}`,
            "invalid_request",
          );
        }
        return installFromFiles(bundled.files, {
          fallbackLabel: bundled.name,
          idOverride: bundled.id,
          source: "builtin",
          allowLifecycleScripts: input.allowLifecycleScripts,
          ...(input.activation ? { activation: input.activation } : {}),
        });
      }

      // 云端等多租户形态：默认不允许在本实例上跑租户装的任意代码
      assertThirdPartyInstallAllowed();
      const { files, origin } = await fetchBundleFiles(input.url ?? "", {
        ...(input.ref ? { ref: input.ref } : {}),
        ...(deps.githubToken ? { token: deps.githubToken } : {}),
        ...(input.localSource ? { localSource: input.localSource } : {}),
      });
      if (input.localSource)
        await input.localSource.resolvePath(input.url ?? "");
      return installFromFiles(files, {
        fallbackLabel: origin.label,
        source: "url",
        repositoryUrl: origin.repositoryUrl,
        headSha: origin.headSha,
        allowLifecycleScripts: input.allowLifecycleScripts,
        ...(input.activation ? { activation: input.activation } : {}),
      });
    },

    async installBundle(input) {
      assertThirdPartyInstallAllowed();
      return installFromFiles(input.files, {
        fallbackLabel: input.label,
        source: "url",
        repositoryUrl: null,
        headSha: null,
        allowLifecycleScripts: input.allowLifecycleScripts,
        ...(input.activation ? { activation: input.activation } : {}),
      });
    },

    listPromptFragments() {
      return contributions.promptFragments.map((item) => item.text);
    },

    listUiEntries() {
      return contributions.ui.map((item) => ({ ...item }));
    },

    async listThemes() {
      const state = await readState();
      const seen = new Set<string>();
      const out: PluginThemeContribution[] = [];
      for (const record of state.installed) {
        if (!record.enabled) continue;
        for (const theme of record.manifest.themes) {
          if (seen.has(theme.id)) continue;
          seen.add(theme.id);
          out.push({
            ...theme,
            pluginId: record.id,
            pluginName: record.manifest.title ?? record.name,
          });
        }
      }
      return out;
    },

    async readAsset({ pluginId, relativePath }) {
      const state = await readState();
      const record = state.installed.find((item) => item.id === pluginId);
      const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
      if (
        !normalized ||
        normalized.includes("..") ||
        normalized
          .split("/")
          .some((part) => part.startsWith(".") || part === "node_modules")
      ) {
        return undefined;
      }
      // 未安装的自带 bundle：资产从内存出（市场卡片图标在安装前也要能显示）
      // 同一个插件可能以 `bundled__<name>` 或 `local__<name>` 两种前缀落位（后者是用户
      // 自己装的那一份，内容就是仓库里这个包），所以 id 找不到时再按包名认一次。
      const bundled =
        bundledBundles.find((item) => item.id === pluginId) ??
        bundledBundles.find((item) => item.name === record?.name);
      // 路由把 URL 里的 `assets/` 段剥掉了，但文件可能就在包根（老的 ha/mihome 是
      // `icon.svg`），也可能真在 `assets/` 下（新插件）。两处都认。
      const bundledFile = (files: Record<string, string>) =>
        files[`assets/${normalized}`] ?? files[normalized];
      if (!record) {
        if (bundled?.manifest.assets !== true) return undefined;
        const content = bundledFile(bundled.files);
        if (
          content === undefined ||
          Buffer.byteLength(content, "utf8") > MAX_ASSET_BYTES
        ) {
          return undefined;
        }
        return {
          content: Buffer.from(content, "utf8"),
          contentType: contentTypeOf(normalized),
        };
      }
      const requestedIcon = createPluginIconResourceReference(
        pluginId,
        `assets/${normalized}`,
      );
      // 内置插件以**当前源码**的清单为准：数据目录里那份是安装当时的副本，随版本升级会
      // 落后（新加的 `assets`/`icon` 在老副本里根本没有，市场图标于是 404）。第三方
      // 插件仍只看它自己的落位记录。
      const effective =
        record.source === "builtin" && bundled
          ? bundled.manifest
          : record.manifest;
      const declaredPath =
        effective.icon ?? effective.ui.find((e) => e.icon)?.icon ?? "";
      const declaredIcon = Boolean(
        requestedIcon &&
          contentTypeOf(normalized).startsWith("image/") &&
          declaredPath !== "" &&
          createPluginIconResourceReference(pluginId, declaredPath) ===
            requestedIcon,
      );
      // 停用收回运行面板；已安装卡片的声明图标仍是只读元信息。
      if (effective.assets !== true || (!record.enabled && !declaredIcon)) {
        return undefined;
      }
      // 内置插件以**当前仓库源码**为准：数据目录里那份是安装当时的副本，随版本升级会
      // 落后（新增的 assets/icon.svg 在老副本里根本不存在，市场图标于是 404）。
      // 第三方插件仍读副本——那是它自己的落位目录。
      if (record.source === "builtin" && bundled) {
        const content = bundledFile(bundled.files);
        if (
          content !== undefined &&
          Buffer.byteLength(content, "utf8") <= MAX_ASSET_BYTES
        ) {
          return {
            content: Buffer.from(content, "utf8"),
            contentType: contentTypeOf(normalized),
          };
        }
      }
      const bundleDir = bundleDirOf(pluginId);
      const absolute = path.resolve(bundleDir, normalized);
      if (!absolute.startsWith(path.resolve(bundleDir) + path.sep)) {
        return undefined;
      }
      try {
        const info = await stat(absolute);
        if (!info.isFile() || info.size > MAX_ASSET_BYTES) return undefined;
        const content = await readFile(absolute);
        return { content, contentType: contentTypeOf(absolute) };
      } catch {
        return undefined;
      }
    },

    routeVisibility({ pluginId, method, path: routePath }) {
      const normalized = routePath.replace(/^\/+/, "");
      const route = contributions.routes.find(
        (item) =>
          item.pluginId === pluginId &&
          item.method === method.toUpperCase() &&
          item.path === normalized,
      );
      if (!route) return undefined;
      return route.publicRoute ? "public" : "private";
    },

    async dispatchRoute({
      pluginId,
      method,
      path: routePath,
      query,
      body,
      headers,
      isAuthenticated,
      signal,
      instanceId,
    }) {
      const normalized = routePath.replace(/^\/+/, "");
      const route = contributions.routes.find(
        (item) =>
          item.pluginId === pluginId &&
          item.method === method.toUpperCase() &&
          item.path === normalized,
      );
      if (!route) return undefined;
      if (!route.publicRoute && !isAuthenticated) {
        return { status: 401, body: { error: "需要登录。" } };
      }
      try {
        const result = await route.handler({
          method: method.toUpperCase(),
          path: normalized,
          query,
          body,
          headers,
          ...(signal ? { signal } : {}),
          ...(instanceId ? { instanceId } : {}),
        });
        if (
          result &&
          typeof result === "object" &&
          "status" in (result as Record<string, unknown>)
        ) {
          const shaped = result as {
            status?: number;
            body?: unknown;
            headers?: Record<string, string>;
          };
          return {
            status: shaped.status ?? 200,
            body: shaped.body ?? null,
            ...(shaped.headers ? { headers: shaped.headers } : {}),
          };
        }
        return { status: 200, body: result ?? null };
      } catch (error) {
        log.warn(
          `[plugins] ${pluginId} 路由 ${normalized} 处理失败：`,
          error instanceof Error ? error.message : String(error),
        );
        return {
          status: 500,
          body: {
            error:
              error instanceof Error ? error.message : "插件路由处理失败。",
          },
        };
      }
    },

    async uninstall(id, options) {
      if (SYSTEM_PLUGIN_NAMES.has(id)) {
        throw new PluginRegistryError("系统插件不可卸载。", "system_plugin");
      }
      const state = await readState();
      const previous = state.installed.find((record) => record.id === id);
      if (!previous) {
        throw new PluginRegistryError("插件未安装。", "not_installed");
      }
      await revokeAndUnload({
        reason: "uninstall",
        previous,
        current: null,
      });
      await restoreBundleDirectory(id);
      if (options?.removeCache !== false)
        await rm(bundleDirOf(id), { recursive: true, force: true });
      await writeState({
        version: 1,
        installed: state.installed.filter((record) => record.id !== id),
      });
      records.delete(id);
      pendingRevocations.delete(id);
      notifyStateChanged({ reason: "uninstall", previous, current: null });
      // 默认彻底清除缓存与数据；原协议显式保留缓存时也保留其持久数据。
      // 停用只收贡献物，不删除数据；原HTTP未传选项仍沿彻底卸载行为。
      if (options?.removeCache !== false) await deps.storage.purgePlugin(id);
    },

    async setEnabled(id, enabled) {
      const state = await readState();
      const record = state.installed.find((item) => item.id === id);
      if (!record) {
        throw new PluginRegistryError("插件未安装。", "not_installed");
      }
      if (
        !pendingRevocations.has(id) &&
        record.enabled === enabled &&
        (!enabled || loaded.has(id))
      )
        return record;
      const updated: InstalledPlugin = { ...record, enabled };
      if (enabled) {
        if (!canLoadInstalledPackage(record))
          throw new PluginRegistryError(
            "当前部署不允许启用第三方插件",
            "install_failed",
          );
        if (pendingRevocations.has(id)) {
          await revokeAndUnload({
            reason: "disable",
            previous: record,
            current: { ...record, enabled: false },
          });
          await restoreBundleDirectory(id);
        }
        const handle = await loadInstalledPlugin(record);
        if (!handle) {
          throw new PluginRegistryError(
            "插件装载失败，无法启用。",
            "install_failed",
          );
        }
      } else {
        await revokeAndUnload({
          reason: "disable",
          previous: record,
          current: updated,
        });
        await restoreBundleDirectory(id);
      }
      await writeState({
        version: 1,
        installed: state.installed.map((item) =>
          item.id === id ? updated : item,
        ),
      });
      records.set(id, updated);
      pendingRevocations.delete(id);
      notifyStateChanged({
        reason: enabled ? "enable" : "disable",
        previous: record,
        current: updated,
      });
      return updated;
    },

    exportPlugin(name, format) {
      const builtin = deps.builtinCatalog.find((entry) => entry.name === name);
      // 已安装插件按「注册表 id」或「插件名」都解析得到（UI 传的是插件名）
      const record =
        records.get(name) ??
        [...records.values()].find((item) => item.name === name);
      const handle = record ? loaded.get(record.id) : undefined;

      if (builtin && !record) {
        const spec: PluginExportSpec = {
          name: builtin.title,
          version: "0.0.0-export",
          description: builtin.description,
          capabilities: builtin.capabilities ?? ["tools"],
          tools: [],
          note: "该插件是 KenFutWork 内置能力，实现留在内核；导出物是**能力声明骨架**，供其他宿主识别它需要什么。",
        };
        return exportPluginBundle(spec, format);
      }

      const spec: PluginExportSpec = {
        name: record?.name ?? name,
        version: record?.version ?? "0.0.0-export",
        description: record?.manifest.description ?? "",
        license: record?.manifest.license ?? null,
        repositoryUrl: record?.repositoryUrl ?? null,
        capabilities: [
          "tools",
          ...(record?.manifest.requiredCapabilities ?? []),
        ],
        tools: handle
          ? handle.toolNames.flatMap((toolName) => {
              const definition = deps.tools.get(toolName);
              return definition
                ? [
                    {
                      name: definition.name,
                      description: definition.description,
                      parameters: definition.parameters,
                    },
                  ]
                : [];
            })
          : [],
        note: "导出物为骨架，工具 execute 需插件作者补全。",
      };
      return exportPluginBundle(spec, format);
    },
    async restore() {
      const state = await readState();
      /**
       * 历史残留收敛：同名插件曾以 `bundled__<包名>` 与 `local__<包名>` 两个 id
       * 各装一份（安装只按 id 去重），两份都启用 → 设置页出现重复行、贡献项重复。
       * 装载前按包名保留 `installedAt` 最新的一份，其余只摘记录——不动插件私有
       * 存储、不触发引擎 purge（那是显式卸载的语义）。
       */
      const keepIdByName = new Map<string, string>();
      for (const record of state.installed) {
        const kept = keepIdByName.get(record.name);
        if (!kept || Date.parse(record.installedAt) > Date.parse(kept ?? "0")) {
          keepIdByName.set(record.name, record.id);
        }
      }
      const dropped = state.installed.filter(
        (record) => keepIdByName.get(record.name) !== record.id,
      );
      const installable = state.installed.filter(
        (record) => keepIdByName.get(record.name) === record.id,
      );
      if (dropped.length > 0) {
        await writeState({ version: 1, installed: installable });
        for (const record of dropped) {
          records.delete(record.id);
          pendingRevocations.delete(record.id);
        }
        log.warn(
          `[plugins] 同名插件重复安装，已收敛为一份：${dropped
            .map((record) => record.id)
            .join("、")}`,
        );
      }
      for (const record of installable) {
        records.set(record.id, record);
        if (pendingRevocations.has(record.id)) {
          log.warn(`[plugins] ${record.id} 撤销未完成，请显式重新启用或卸载。`);
          continue;
        }
        if (!record.enabled) continue;
        if (!canLoadInstalledPackage(record)) {
          log.info(
            `[plugins] 当前部署禁止第三方插件：跳过 ${record.id} 重启装载。`,
          );
          continue;
        }
        const alreadyLoaded = loaded.has(record.id);
        const handle = await loadInstalledPlugin(record);
        if (!handle) {
          log.warn(
            `[plugins] ${record.id} 启动装载失败，已跳过（不阻断启动）。`,
          );
        } else if (!alreadyLoaded) {
          notifyStateChanged({
            reason: "restore",
            previous: null,
            current: record,
          });
        }
      }
    },

    async shutdown() {
      for (const id of new Set([...loaded.keys(), ...pendingRevocations])) {
        const record = records.get(id);
        if (record)
          await revokeAndUnload({
            reason: "shutdown",
            previous: record,
            current: record,
          });
        else await unloadPlugin(id);
        await restoreBundleDirectory(id);
        pendingRevocations.delete(id);
        if (record)
          notifyStateChanged({
            reason: "shutdown",
            previous: record,
            current: record,
          });
      }
    },
  };
  return {
    ...service,
    install: (input) => serializeMutation(() => service.install(input)),
    uninstall: (id, options) =>
      serializeMutation(() => service.uninstall(id, options)),
    setEnabled: (id, enabled) =>
      serializeMutation(() => service.setEnabled(id, enabled)),
    restore: () => serializeMutation(() => service.restore()),
    shutdown() {
      if (!shutdownTask) {
        closing = true;
        shutdownTask = mutationTail
          .then(() => service.shutdown())
          .catch((error: unknown) => {
            // 释放失败保留handle与贡献物；关闭准入仍夹紧，显式重试才能再次确认释放。
            shutdownTask = null;
            throw error;
          });
      }
      return shutdownTask;
    },
  };
}
