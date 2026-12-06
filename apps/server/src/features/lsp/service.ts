import { readFile, stat } from "node:fs/promises";
import { extname, isAbsolute, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import type { CodeExecutionScope } from "@kenfutwork/shared";
import type { CapabilityRegistry } from "../../kernel/types.js";
import { JsonRpcClient, type JsonRpcRequestOptions } from "./jsonrpc-client.js";
import {
  languageServerEnvironment,
  missingLanguageServerMessage,
  resolveLanguageServer,
} from "./providers.js";
import {
  initializeCapabilities,
  negotiatePositionEncoding,
  normalizeDiagnostics,
  normalizeHover,
  normalizeLocations,
  normalizeSymbols,
  type ServerCapabilities,
  supportsCapability,
} from "./translate.js";
import {
  LSP_LANGUAGE_PROVIDER_CAPABILITY,
  type LspDiagnosticsResult,
  LspError,
  type LspFileTarget,
  type LspHoverResult,
  type LspLocation,
  type LspPosition,
  type LspServerProvider,
  type LspService,
  type LspSymbol,
  type LspWorkspaceTarget,
} from "./types.js";

/**
 * stdio LSP Service Provider：按 `(Task 主目录真实路径, provider languageId)`
 * 管理语言服务器会话。
 *
 * - 首次查询单飞启动；同一会话的文档同步与请求串行执行，避免
 *   didOpen/didChange 与查询交错；
 * - 文件路径一律先经 `ExecutionScopeHandle.resolvePath` 校验，越界路径
 *   在启动任何进程前被拒绝；
 * - 空闲超时回收会话；插件卸载（`close()`）关闭全部会话；
 * - 传输失败时只对只读查询自动重试一次（读操作可安全重放），
 *   JSON-RPC 业务错误与超时不重试。
 */

/** 单次只读查询等待上限：语言服务器首次索引大仓可能较慢，但不能无限挂起调用。 */
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
/** initialize 需要加载语言服务器与索引，单独给更长的等待上限。 */
const DEFAULT_INITIALIZE_TIMEOUT_MS = 30_000;
/** 诊断是服务器主动推送；给一个有限等待窗口，超时标记结果可能过期。 */
const DEFAULT_DIAGNOSTICS_WAIT_MS = 3_000;
/** 空闲会话回收阈值：保持常用项目免冷启动，又不长期占用内存与文件句柄。 */
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_IDLE_SWEEP_INTERVAL_MS = 30_000;
/** 协议内关闭与信号升级的等待上限。 */
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000;
const DEFAULT_KILL_GRACE_MS = 2_000;
/** 单条服务器消息与 stderr 保留上限，防止异常服务器耗尽服务端内存。 */
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_STDERR_BYTES = 1024 * 1024;

/** 这些数值属于语言服务器协议的生命周期边界，暂不进全局治理表；需要用户可调时再加设置项。 */
export interface StdioLspTimings {
  requestTimeoutMs?: number;
  initializeTimeoutMs?: number;
  diagnosticsWaitMs?: number;
  idleTimeoutMs?: number;
  idleSweepIntervalMs?: number;
  shutdownTimeoutMs?: number;
  killGraceMs?: number;
  maxMessageBytes?: number;
  maxStderrBytes?: number;
}

export interface StdioLspServiceOptions {
  /** 读取语言服务器贡献者；每次查询重新读取，外部插件可在启动后注册。 */
  capabilities: Pick<CapabilityRegistry, "list">;
  ambientEnv?: NodeJS.ProcessEnv;
  timings?: StdioLspTimings;
}

interface ProviderMatch {
  provider: LspServerProvider;
  /** `didOpen` 使用的文件语言。 */
  languageId: string;
}

interface LanguageServerSession {
  key: string;
  rootDirectory: string;
  /** 本会话是否允许从项目 node_modules/.bin 启动；只读 Task 为假。 */
  allowWorkspaceBin: boolean;
  client: JsonRpcClient;
  capabilities: ServerCapabilities;
  documents: Map<string, { version: number; text: string }>;
  lastUsed: number;
  /** 正在执行的查询数；清扫跳过活跃会话，避免关闭仍在等待响应的服务器。 */
  active: number;
  queue: Promise<void>;
}

interface FileDocument {
  uri: string;
  text: string;
  changed: boolean;
  /** 同步前的诊断序号；用于判断推送是否属于本次文档变更。 */
  diagnosticsRevision: number;
}

export class StdioLspService implements LspService {
  private readonly ambientEnv: NodeJS.ProcessEnv;
  private readonly timings: Required<StdioLspTimings>;
  private readonly sessions = new Map<string, LanguageServerSession>();
  private readonly starting = new Map<string, Promise<LanguageServerSession>>();
  /** 正在收尾的会话；close() 要等它们完成，避免进程比插件卸载活得更久。 */
  private readonly retirements = new Set<Promise<void>>();
  /** 关闭失败的会话留待下次清扫或 `close()` 重试，不静默丢弃。 */
  private readonly pendingRetirements = new Map<
    JsonRpcClient,
    () => Promise<void>
  >();
  private readonly sweepTimer: NodeJS.Timeout;
  private sweeping = false;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(private readonly options: StdioLspServiceOptions) {
    this.ambientEnv = options.ambientEnv ?? process.env;
    this.timings = {
      requestTimeoutMs:
        options.timings?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
      initializeTimeoutMs:
        options.timings?.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS,
      diagnosticsWaitMs:
        options.timings?.diagnosticsWaitMs ?? DEFAULT_DIAGNOSTICS_WAIT_MS,
      idleTimeoutMs: options.timings?.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
      idleSweepIntervalMs:
        options.timings?.idleSweepIntervalMs ?? DEFAULT_IDLE_SWEEP_INTERVAL_MS,
      shutdownTimeoutMs:
        options.timings?.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS,
      killGraceMs: options.timings?.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
      maxMessageBytes:
        options.timings?.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
      maxStderrBytes:
        options.timings?.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES,
    };
    this.sweepTimer = setInterval(
      () => void this.sweepIdleSessions(),
      this.timings.idleSweepIntervalMs,
    );
    this.sweepTimer.unref();
  }

  async definition(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspLocation[]> {
    assertPosition(position);
    return this.withFile(target, signal, async (session, document) => {
      requireCapability(session.capabilities.definitionProvider, "定义跳转");
      const payload = await session.client.request(
        "textDocument/definition",
        {
          textDocument: { uri: document.uri },
          position: wirePosition(position),
        },
        requestOptions(signal),
      );
      return normalizeLocations(payload);
    });
  }

  async references(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspLocation[]> {
    assertPosition(position);
    return this.withFile(target, signal, async (session, document) => {
      requireCapability(session.capabilities.referencesProvider, "引用查询");
      const payload = await session.client.request(
        "textDocument/references",
        {
          textDocument: { uri: document.uri },
          position: wirePosition(position),
          context: { includeDeclaration: true },
        },
        requestOptions(signal),
      );
      return normalizeLocations(payload);
    });
  }

  async hover(
    target: LspFileTarget,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<LspHoverResult | null> {
    assertPosition(position);
    return this.withFile(target, signal, async (session, document) => {
      requireCapability(session.capabilities.hoverProvider, "类型文档");
      const payload = await session.client.request(
        "textDocument/hover",
        {
          textDocument: { uri: document.uri },
          position: wirePosition(position),
        },
        requestOptions(signal),
      );
      return normalizeHover(payload);
    });
  }

  async documentSymbols(
    target: LspFileTarget,
    signal?: AbortSignal,
  ): Promise<LspSymbol[]> {
    return this.withFile(target, signal, async (session, document) => {
      requireCapability(
        session.capabilities.documentSymbolProvider,
        "文档符号",
      );
      const payload = await session.client.request(
        "textDocument/documentSymbol",
        { textDocument: { uri: document.uri } },
        requestOptions(signal),
      );
      return normalizeSymbols(payload, document.uri);
    });
  }

  async workspaceSymbols(
    target: LspWorkspaceTarget,
    query: string,
    signal?: AbortSignal,
  ): Promise<LspSymbol[]> {
    const queryText = query.trim();
    if (!queryText)
      throw new LspError("invalid_query", "工作区符号查询词不能为空。");
    const scope = target.scopeHandle.describe();
    const rootDirectory = scope.rootDirectory;
    const allowWorkspaceBin =
      target.allowWorkspaceBin !== false && scope.sandboxMode !== "read-only";
    return this.runWithRetry(
      () => this.workspaceSession(rootDirectory, allowWorkspaceBin, signal),
      signal,
      async (session) => {
        requireCapability(
          session.capabilities.workspaceSymbolProvider,
          "工作区符号搜索",
        );
        const payload = await session.client.request(
          "workspace/symbol",
          { query: queryText },
          requestOptions(signal),
        );
        return normalizeSymbols(payload);
      },
    );
  }

  async diagnostics(
    target: LspFileTarget,
    signal?: AbortSignal,
  ): Promise<LspDiagnosticsResult> {
    return this.withFile(target, signal, async (session, document) => {
      const before = document.diagnosticsRevision;
      const latest = session.client.latestDiagnostics(document.uri);
      if (latest && (!document.changed || latest.revision > before))
        return {
          diagnostics: normalizeDiagnostics(document.uri, latest.diagnostics),
          pending: false,
        };
      const pushed = await session.client.waitForDiagnostics(
        document.uri,
        before,
        this.timings.diagnosticsWaitMs,
        signal,
      );
      if (pushed)
        return {
          diagnostics: normalizeDiagnostics(document.uri, pushed.diagnostics),
          pending: false,
        };
      return {
        diagnostics: latest
          ? normalizeDiagnostics(document.uri, latest.diagnostics)
          : [],
        pending: true,
      };
    });
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    clearInterval(this.sweepTimer);
    this.closing = (async () => {
      const starting = [...this.starting.values()];
      await Promise.allSettled(starting);
      await this.settleRetirements();
      const sessions = [...this.sessions.values()];
      this.sessions.clear();
      const results = await Promise.allSettled([
        ...sessions.map((session) => session.client.close()),
        ...[...this.pendingRetirements.values()].map((retry) => retry()),
      ]);
      this.pendingRetirements.clear();
      await this.settleRetirements();
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "部分语言服务器关闭失败。");
    })();
    return this.closing;
  }

  private async withFile<T>(
    target: LspFileTarget,
    signal: AbortSignal | undefined,
    run: (session: LanguageServerSession, document: FileDocument) => Promise<T>,
  ): Promise<T> {
    signal?.throwIfAborted();
    const absolutePath = await target.scopeHandle.resolvePath(
      target.filePath,
      "read",
    );
    const match = this.providerForPath(absolutePath);
    const scope = target.scopeHandle.describe();
    const rootDirectory = resolveWorkspaceRoot(scope, absolutePath);
    const allowWorkspaceBin =
      target.allowWorkspaceBin !== false && scope.sandboxMode !== "read-only";
    const text = await readDocument(
      absolutePath,
      target.scopeHandle.backend.limits.codeReadMaxBytes,
    );
    const uri = pathToFileURL(absolutePath).href;
    return this.runWithSession(
      rootDirectory,
      match.provider,
      allowWorkspaceBin,
      signal,
      async (session) => {
        const diagnosticsRevision = session.client.diagnosticsRevision(uri);
        const changed = await this.ensureDocument(
          session,
          uri,
          match.languageId,
          text,
        );
        return run(session, { uri, text, changed, diagnosticsRevision });
      },
    );
  }

  private runWithSession<T>(
    rootDirectory: string,
    provider: LspServerProvider,
    allowWorkspaceBin: boolean,
    signal: AbortSignal | undefined,
    run: (session: LanguageServerSession) => Promise<T>,
  ): Promise<T> {
    return this.runWithRetry(
      () => this.sessionFor(rootDirectory, provider, allowWorkspaceBin, signal),
      signal,
      run,
    );
  }

  private async runWithRetry<T>(
    acquire: () => Promise<LanguageServerSession>,
    signal: AbortSignal | undefined,
    run: (session: LanguageServerSession) => Promise<T>,
  ): Promise<T> {
    let attempt = 0;
    for (;;) {
      const session = await acquire();
      session.lastUsed = Date.now();
      session.active += 1;
      try {
        return await this.enqueue(session, async () => {
          signal?.throwIfAborted();
          return run(session);
        });
      } catch (error) {
        // 只读查询可安全重放：会话进程已退出时重建一次。
        // 超时与 JSON-RPC 业务错误不重试，避免重复等待或掩盖服务器问题。
        if (attempt === 0 && session.client.dead) {
          attempt += 1;
          await this.retire(session);
          continue;
        }
        throw error;
      } finally {
        session.active -= 1;
      }
    }
  }

  private enqueue<T>(
    session: LanguageServerSession,
    run: () => Promise<T>,
  ): Promise<T> {
    const result = session.queue.then(run, run);
    session.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private sessionFor(
    rootDirectory: string,
    provider: LspServerProvider,
    allowWorkspaceBin: boolean,
    signal: AbortSignal | undefined,
  ): Promise<LanguageServerSession> {
    if (this.closed)
      return Promise.reject(new LspError("closed", "LSP 服务已关闭。"));
    signal?.throwIfAborted();
    const key = sessionKey(
      rootDirectory,
      provider.languageId,
      allowWorkspaceBin,
    );
    const existing = this.sessions.get(key);
    if (existing && !existing.client.dead) {
      existing.lastUsed = Date.now();
      return Promise.resolve(existing);
    }
    if (existing) void this.retire(existing);
    const starting = this.starting.get(key);
    if (starting) return starting;
    const promise = this.openSession(rootDirectory, provider, allowWorkspaceBin)
      .then(async (session) => {
        if (this.closed) {
          await this.retireClient(session.client);
          throw new LspError("closed", "LSP 服务已关闭。");
        }
        this.sessions.set(key, session);
        return session;
      })
      .finally(() => this.starting.delete(key));
    this.starting.set(key, promise);
    return promise;
  }

  private async openSession(
    rootDirectory: string,
    provider: LspServerProvider,
    allowWorkspaceBin: boolean,
  ): Promise<LanguageServerSession> {
    const resolved = await resolveLanguageServer(
      provider,
      rootDirectory,
      this.ambientEnv,
      { allowWorkspaceBin },
    );
    if (!resolved)
      throw new LspError(
        "server_missing",
        missingLanguageServerMessage(provider),
      );
    const client = new JsonRpcClient({
      command: resolved.executable,
      args: resolved.command.args,
      cwd: rootDirectory,
      env: languageServerEnvironment(
        this.ambientEnv,
        resolved.command.env ?? {},
      ),
      requestTimeoutMs: this.timings.requestTimeoutMs,
      maxMessageBytes: this.timings.maxMessageBytes,
      maxStderrBytes: this.timings.maxStderrBytes,
      shutdownTimeoutMs: this.timings.shutdownTimeoutMs,
      killGraceMs: this.timings.killGraceMs,
    });
    try {
      const capabilities = await this.handshake(
        client,
        rootDirectory,
        provider,
      );
      return {
        key: sessionKey(rootDirectory, provider.languageId, allowWorkspaceBin),
        rootDirectory,
        allowWorkspaceBin,
        client,
        capabilities,
        documents: new Map(),
        lastUsed: Date.now(),
        active: 0,
        queue: Promise.resolve(),
      };
    } catch (error) {
      await this.retireClient(client);
      throw error;
    }
  }

  private async handshake(
    client: JsonRpcClient,
    rootDirectory: string,
    provider: LspServerProvider,
  ): Promise<ServerCapabilities> {
    const rootUri = pathToFileURL(rootDirectory).href;
    const result = await client.request(
      "initialize",
      {
        processId: null,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: "workspace" }],
        capabilities: LSP_CLIENT_CAPABILITIES,
        initializationOptions: provider.initializationOptions ?? null,
      },
      { timeoutMs: this.timings.initializeTimeoutMs },
    );
    const capabilities = initializeCapabilities(result);
    negotiatePositionEncoding(capabilities.positionEncoding);
    await client.notify("initialized", {});
    return capabilities;
  }

  private async workspaceSession(
    rootDirectory: string,
    allowWorkspaceBin: boolean,
    signal: AbortSignal | undefined,
  ): Promise<LanguageServerSession> {
    const live = [...this.sessions.values()]
      .filter(
        (session) =>
          session.rootDirectory === rootDirectory &&
          session.allowWorkspaceBin === allowWorkspaceBin &&
          !session.client.dead,
      )
      .sort((left, right) => right.lastUsed - left.lastUsed)[0];
    if (live) {
      live.lastUsed = Date.now();
      return live;
    }
    const providers = this.listProviders();
    const missing: LspServerProvider[] = [];
    for (const provider of providers) {
      signal?.throwIfAborted();
      const resolved = await resolveLanguageServer(
        provider,
        rootDirectory,
        this.ambientEnv,
        { allowWorkspaceBin },
      );
      if (!resolved) {
        missing.push(provider);
        continue;
      }
      return this.sessionFor(
        rootDirectory,
        provider,
        allowWorkspaceBin,
        signal,
      );
    }
    throw new LspError(
      "server_missing",
      missingWorkspaceServerMessage(missing),
    );
  }

  private providerForPath(absolutePath: string): ProviderMatch {
    const extension = extname(absolutePath).toLowerCase();
    // 同一扩展由先注册的 provider 处理：内置先于外部插件，后者只补新语言。
    for (const provider of this.listProviders()) {
      const languageId = provider.extensionToLanguage[extension];
      if (languageId) return { provider, languageId };
    }
    throw new LspError(
      "unsupported_language",
      `当前没有为 ${extension || "无扩展名"} 文件注册语言服务器。可以安装对应语言服务器插件，或改用 Read、Grep 或 Glob 直接检索。`,
    );
  }

  /** 每次查询重新读取贡献者：外部插件可以在启动后补注册语言服务器。 */
  private listProviders(): LspServerProvider[] {
    return this.options.capabilities
      .list<unknown>(LSP_LANGUAGE_PROVIDER_CAPABILITY)
      .map((registration) => validateProvider(registration.value));
  }

  private async ensureDocument(
    session: LanguageServerSession,
    uri: string,
    languageId: string,
    text: string,
  ): Promise<boolean> {
    const existing = session.documents.get(uri);
    if (!existing) {
      await session.client.notify("textDocument/didOpen", {
        textDocument: { uri, languageId, version: 1, text },
      });
      session.documents.set(uri, { version: 1, text });
      return true;
    }
    if (existing.text === text) return false;
    const version = existing.version + 1;
    await session.client.notify("textDocument/didChange", {
      textDocument: { uri, version },
      // 全量替换是合法的 Incremental 变更；同时避免维护增量区间。
      contentChanges: [{ text }],
    });
    session.documents.set(uri, { version, text });
    return true;
  }

  private async sweepIdleSessions(): Promise<void> {
    if (this.sweeping || this.closed) return;
    this.sweeping = true;
    try {
      const now = Date.now();
      const expired = [...this.sessions.values()].filter(
        (session) =>
          session.active === 0 &&
          (session.client.dead ||
            now - session.lastUsed >= this.timings.idleTimeoutMs),
      );
      for (const session of expired) await this.retire(session);
      if (this.pendingRetirements.size) await this.retryRetirements();
    } finally {
      this.sweeping = false;
    }
  }

  private retire(session: LanguageServerSession): Promise<void> {
    if (this.sessions.get(session.key) === session)
      this.sessions.delete(session.key);
    const retirement = this.retireClient(session.client);
    this.retirements.add(retirement);
    void retirement.then(() => this.retirements.delete(retirement));
    return retirement;
  }

  /** 收尾中的会话最终都会 resolve（关闭失败已登记重试），这里只等真实结束。 */
  private async settleRetirements(): Promise<void> {
    while (this.retirements.size > 0)
      await Promise.allSettled([...this.retirements]);
  }

  /** 关闭失败先登记，留给下次清扫与 `close()` 重试。 */
  private async retireClient(client: JsonRpcClient): Promise<void> {
    try {
      await client.close();
    } catch {
      this.pendingRetirements.set(client, () => client.close());
    }
  }

  private async retryRetirements(): Promise<void> {
    for (const [client, retry] of this.pendingRetirements) {
      try {
        await retry();
        this.pendingRetirements.delete(client);
      } catch {
        // 进程仍在运行；保留登记，由后续清扫或 close() 再次重试。
      }
    }
  }
}

export function createStdioLspService(
  options: StdioLspServiceOptions,
): LspService {
  return new StdioLspService(options);
}

/** 会话键：主目录真实路径 + provider 语言分组 + 是否允许项目内安装。 */
function sessionKey(
  rootDirectory: string,
  languageId: string,
  allowWorkspaceBin: boolean,
): string {
  return `${rootDirectory}\u0000${languageId}\u0000${allowWorkspaceBin ? "workspace-bin" : "path-only"}`;
}

/** 文件所在的最具体授权根：主目录或某个附加目录。 */
export function resolveWorkspaceRoot(
  scope: Pick<CodeExecutionScope, "rootDirectory" | "additionalDirectories">,
  absolutePath: string,
): string {
  const roots = [
    scope.rootDirectory,
    ...scope.additionalDirectories.map((directory) => directory.path),
  ];
  const containing = roots
    .filter((root) => isInside(root, absolutePath))
    .sort((left, right) => right.length - left.length);
  return containing[0] ?? scope.rootDirectory;
}

function isInside(root: string, path: string): boolean {
  const tail = relative(root, path);
  return (
    tail === "" ||
    (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`))
  );
}

function validateProvider(value: unknown): LspServerProvider {
  if (value === null || typeof value !== "object")
    throw new LspError("invalid_provider", "语言服务器注册项必须是对象。");
  const provider = value as LspServerProvider;
  if (typeof provider.id !== "string" || !provider.id.trim())
    throw new LspError("invalid_provider", "语言服务器注册项缺少 id。");
  if (typeof provider.languageId !== "string" || !provider.languageId.trim())
    throw new LspError(
      "invalid_provider",
      `语言服务器 ${provider.id} 缺少 languageId。`,
    );
  if (typeof provider.displayName !== "string" || !provider.displayName.trim())
    throw new LspError(
      "invalid_provider",
      `语言服务器 ${provider.id} 缺少 displayName。`,
    );
  if (
    provider.extensionToLanguage === null ||
    typeof provider.extensionToLanguage !== "object"
  )
    throw new LspError(
      "invalid_provider",
      `语言服务器 ${provider.id} 缺少 extensionToLanguage。`,
    );
  for (const [extension, languageId] of Object.entries(
    provider.extensionToLanguage,
  )) {
    if (!extension.startsWith(".") || extension !== extension.toLowerCase())
      throw new LspError(
        "invalid_provider",
        `语言服务器 ${provider.id} 的扩展名 ${extension} 必须是小写并带前导点。`,
      );
    if (typeof languageId !== "string" || !languageId)
      throw new LspError(
        "invalid_provider",
        `语言服务器 ${provider.id} 的扩展名 ${extension} 没有 languageId。`,
      );
  }
  if (!Array.isArray(provider.commands) || provider.commands.length === 0)
    throw new LspError(
      "invalid_provider",
      `语言服务器 ${provider.id} 至少需要一个启动命令。`,
    );
  for (const command of provider.commands) {
    if (
      typeof command.command !== "string" ||
      !command.command.trim() ||
      !Array.isArray(command.args) ||
      typeof command.installHint !== "string" ||
      !command.installHint.trim()
    )
      throw new LspError(
        "invalid_provider",
        `语言服务器 ${provider.id} 的启动命令配置不完整。`,
      );
  }
  return provider;
}

async function readDocument(path: string, maxBytes: number): Promise<string> {
  const metadata = await stat(path);
  if (!metadata.isFile())
    throw new LspError(
      "document_unreadable",
      `只能对普通文件执行代码智能查询：${path}`,
    );
  if (metadata.size > maxBytes)
    throw new LspError(
      "document_too_large",
      `文件 ${path} 超过单文件读取上限 ${maxBytes} 字节，语言服务器不会打开它。`,
    );
  return readFile(path, "utf8");
}

function assertPosition(position: LspPosition): void {
  if (
    !Number.isInteger(position.line) ||
    position.line < 0 ||
    !Number.isInteger(position.character) ||
    position.character < 0
  )
    throw new LspError(
      "invalid_position",
      "行与字符位置必须是非负整数（LSP 从 0 开始计数）。",
    );
}

function wirePosition(position: LspPosition): LspPosition {
  return { line: position.line, character: position.character };
}

function requestOptions(
  signal: AbortSignal | undefined,
): JsonRpcRequestOptions {
  return signal ? { signal } : {};
}

function requireCapability(value: unknown, label: string): void {
  if (!supportsCapability(value))
    throw new LspError(
      "unsupported_operation",
      `当前语言服务器不支持${label}。`,
    );
}

function missingWorkspaceServerMessage(
  missing: readonly LspServerProvider[],
): string {
  if (missing.length === 0)
    return "当前没有注册任何语言服务器，不能执行工作区符号搜索。可以安装语言服务器插件，或改用 Read、Grep 或 Glob。";
  return [
    "本机没有找到可用于该 Task 的语言服务器。",
    ...missing.map((provider) => missingLanguageServerMessage(provider)),
  ].join("\n\n");
}

/** initialize 客户端能力：只声明本服务真正使用的能力。 */
const LSP_CLIENT_CAPABILITIES = {
  general: { positionEncodings: ["utf-16"] },
  workspace: { workspaceFolders: true, configuration: true },
  textDocument: {
    synchronization: { dynamicRegistration: false },
    hover: { contentFormat: ["markdown", "plaintext"] },
    definition: { linkSupport: true },
    references: {},
    documentSymbol: {
      hierarchicalDocumentSymbolSupport: true,
      symbolKind: {
        valueSet: [
          1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
          21, 22, 23, 24, 25, 26,
        ],
      },
    },
    publishDiagnostics: { versionSupport: true },
  },
} as const;
