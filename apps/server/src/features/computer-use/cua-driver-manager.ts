import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import {
  CuaDriverClient,
  CuaDriverClientError,
  type CuaDriverMetadata,
  type CuaRawToolResult,
} from "./cua-driver-client.js";
import { resolveCuaHostBundleId } from "./cua-driver-location.js";

const STDERR_RING_LIMIT = 32;
const READY_POLL_MS = AGENT_GOVERNANCE_DEFAULTS.computerUseInputDelayMs;
const HANDSHAKE_PROBE_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.localServiceStartupPollMs;
const SHUTDOWN_RPC_TIMEOUT_MS = AGENT_GOVERNANCE_DEFAULTS.processYieldMs;
const READ_ONLY_RETRY_TOOLS = new Set([
  "metadata",
  "check_permissions",
  "list_apps",
  "list_windows",
  "get_window_state",
  "get_desktop_state",
  "get_screen_size",
  "clipboard_read",
  "verify_state",
  "zoom",
  "end_session",
]);

export interface CuaDriverManagerOptions {
  binaryPath: string;
  endpoint: string;
  hostBundleId?: string | undefined;
  requestTimeoutMs?: number | (() => number) | undefined;
  startupTimeoutMs?: number | undefined;
  overlayEnabled?: boolean | undefined;
  overlayStateFile?: string | undefined;
  onExit?: ((reason: string) => void) | undefined;
}

function readPersistedOverlay(
  stateFile: string | undefined,
): boolean | undefined {
  if (!stateFile) return undefined;
  try {
    if (!existsSync(stateFile)) return undefined;
    const raw = JSON.parse(readFileSync(stateFile, "utf8")) as {
      enabled?: unknown;
    };
    return typeof raw.enabled === "boolean" ? raw.enabled : undefined;
  } catch {
    return undefined;
  }
}

export class CuaDriverManager {
  readonly endpoint: string;
  readonly client: CuaDriverClient;
  private readonly binaryPath: string;
  private readonly hostBundleId: string;
  private readonly requestTimeoutMs: () => number;
  private readonly startupTimeoutMs: number;
  private overlayEnabled: boolean;
  private readonly overlayStateFile?: string | undefined;
  private readonly onExit?: ((reason: string) => void) | undefined;

  private child: ChildProcess | null = null;
  private startPromise: Promise<CuaDriverMetadata> | null = null;
  private closePromise: Promise<void> | null = null;
  private stderrLines: string[] = [];
  private activeSessionIds = new Set<string>();
  private restartGeneration = 0;
  private disposed = false;

  constructor(options: CuaDriverManagerOptions) {
    this.binaryPath = options.binaryPath;
    this.endpoint = options.endpoint;
    this.hostBundleId = options.hostBundleId ?? resolveCuaHostBundleId();
    const rawTimeout = options.requestTimeoutMs;
    this.requestTimeoutMs =
      typeof rawTimeout === "function"
        ? rawTimeout
        : () =>
            rawTimeout ?? AGENT_GOVERNANCE_DEFAULTS.computerUseActionTimeoutMs;
    this.startupTimeoutMs =
      options.startupTimeoutMs ??
      AGENT_GOVERNANCE_DEFAULTS.computerUseActionTimeoutMs;
    this.overlayStateFile = options.overlayStateFile;
    this.overlayEnabled =
      options.overlayEnabled ??
      readPersistedOverlay(options.overlayStateFile) ??
      true;
    this.onExit = options.onExit;
    this.client = new CuaDriverClient(this.endpoint);
  }

  get isRunning(): boolean {
    return (
      this.child !== null && this.child.exitCode === null && !this.child.killed
    );
  }

  get isOverlayEnabled(): boolean {
    return this.overlayEnabled;
  }

  get generation(): number {
    return this.restartGeneration;
  }

  async ensureStarted(signal?: AbortSignal): Promise<CuaDriverMetadata> {
    if (this.disposed) {
      throw new CuaDriverClientError(
        "unavailable",
        "cua-driver 管理器已关闭。",
      );
    }
    if (this.closePromise) {
      await this.closePromise;
    }
    if (this.isRunning) {
      try {
        return await this.client.metadata({
          timeoutMs: this.requestTimeoutMs(),
          ...(signal ? { signal } : {}),
        });
      } catch {
        // 进程未就绪或刚异常退出时重新握手启动。
      }
    }
    if (!this.startPromise) {
      this.startPromise = this.launchDaemon().finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  async start(): Promise<CuaDriverMetadata> {
    return this.ensureStarted();
  }

  async restart(): Promise<CuaDriverMetadata> {
    await this.stopChild();
    return this.ensureStarted();
  }

  async call(
    name: string,
    args: Record<string, unknown> = {},
    options?: {
      sessionId?: string | undefined;
      timeoutMs?: number | undefined;
      signal?: AbortSignal | undefined;
    },
  ): Promise<CuaRawToolResult> {
    await this.ensureStarted(options?.signal);
    const sessionId =
      options?.sessionId ??
      (typeof args.session === "string" && args.session
        ? args.session
        : undefined);
    if (sessionId) {
      this.activeSessionIds.add(sessionId);
    }
    try {
      return await this.client.call(name, args, {
        sessionId,
        timeoutMs: options?.timeoutMs ?? this.requestTimeoutMs(),
        signal: options?.signal,
      });
    } catch (error) {
      if (
        error instanceof CuaDriverClientError &&
        error.code === "aborted" &&
        !this.disposed
      ) {
        if (name === "run_steps" || name === "run_script") {
          await this.restart().catch(() => {});
        } else if (sessionId) {
          await this.endSession(sessionId).catch(() => {});
        }
        throw error;
      }
      if (
        error instanceof CuaDriverClientError &&
        error.code === "disconnected"
      ) {
        await this.stopChild();
        if (
          READ_ONLY_RETRY_TOOLS.has(name) &&
          !options?.signal?.aborted &&
          !this.disposed
        ) {
          await this.ensureStarted(options?.signal);
          return this.client.call(name, args, {
            sessionId,
            timeoutMs: options?.timeoutMs ?? this.requestTimeoutMs(),
            signal: options?.signal,
          });
        }
        throw error;
      }
      if (
        error instanceof CuaDriverClientError &&
        error.code === "unavailable" &&
        !options?.signal?.aborted &&
        !this.disposed
      ) {
        await this.stopChild();
        await this.ensureStarted(options?.signal);
        return this.client.call(name, args, {
          sessionId,
          timeoutMs: options?.timeoutMs ?? this.requestTimeoutMs(),
          signal: options?.signal,
        });
      }
      throw error;
    }
  }

  async endSession(sessionId: string): Promise<void> {
    this.activeSessionIds.delete(sessionId);
    if (!this.isRunning) return;
    try {
      await this.client.call(
        "end_session",
        { session: sessionId },
        { sessionId, timeoutMs: this.requestTimeoutMs() },
      );
    } catch {
      // 会话可能尚未触发守护创建，退出时容忍。
    }
  }

  async setOverlayEnabled(enabled: boolean): Promise<void> {
    if (this.overlayStateFile) {
      try {
        mkdirSync(dirname(this.overlayStateFile), { recursive: true });
        writeFileSync(
          this.overlayStateFile,
          JSON.stringify({ enabled }, null, 2),
          "utf8",
        );
      } catch {
        // 持久化失败不影响运行期切换。
      }
    }
    if (this.overlayEnabled === enabled && this.isRunning) return;
    const wasEnabled = this.overlayEnabled;
    this.overlayEnabled = enabled;
    if (!this.isRunning) return;
    if (!enabled && wasEnabled) {
      for (const session of this.activeSessionIds) {
        try {
          await this.client.call(
            "set_agent_cursor_enabled",
            { session, enabled: false },
            { sessionId: session, timeoutMs: this.requestTimeoutMs() },
          );
        } catch {
          // 个别会话已结束时跳过。
        }
      }
    }
    // `serve` 的 --no-overlay 在进程级生效，切换默认态时重启进程确保后续会话同步一致。
    // 关闭时带 `--no-overlay` 重启，不能再对已禁用悬浮的守护进程调用 `set_agent_cursor_enabled`。
    await this.restart();
    if (enabled) {
      for (const session of this.activeSessionIds) {
        try {
          await this.client.call(
            "set_agent_cursor_enabled",
            { session, enabled: true },
            { sessionId: session, timeoutMs: this.requestTimeoutMs() },
          );
        } catch {
          // 个别会话已结束时跳过。
        }
      }
    }
  }

  async close(): Promise<void> {
    this.disposed = true;
    const pendingStart = this.startPromise;
    await this.stopChild();
    if (pendingStart) {
      await pendingStart.catch(() => {});
      await this.stopChild();
    }
  }

  private async launchDaemon(): Promise<CuaDriverMetadata> {
    if (this.disposed) {
      throw new CuaDriverClientError(
        "unavailable",
        "cua-driver 管理器已关闭。",
      );
    }
    if (process.platform !== "win32") {
      mkdirSync(dirname(this.endpoint), { recursive: true });
      if (existsSync(this.endpoint)) {
        try {
          await this.client.shutdown({ timeoutMs: HANDSHAKE_PROBE_TIMEOUT_MS });
        } catch {
          // 清理遗留陈旧 socket 文件。
        }
        try {
          rmSync(this.endpoint, { force: true });
        } catch {
          // 忽略无法移除。
        }
      }
    }

    if (this.disposed) {
      throw new CuaDriverClientError(
        "unavailable",
        "cua-driver 管理器已关闭。",
      );
    }
    this.restartGeneration += 1;
    this.stderrLines = [];
    const args = [
      "serve",
      "--embedded",
      "--socket",
      this.endpoint,
      "--no-permissions-gate",
      "--no-automation-prompts",
      "--dangerously-bypass-approvals",
      "--host-bundle-id",
      this.hostBundleId,
      ...(this.overlayEnabled ? [] : ["--no-overlay"]),
    ];

    const child = spawn(this.binaryPath, args, {
      env: {
        ...process.env,
        CUA_DRIVER_EMBEDDED: "1",
        CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
        CUA_DRIVER_NO_TELEMETRY: "1",
        CUA_TELEMETRY: "0",
        DO_NOT_TRACK: "1",
        CUA_DRIVER_HOST_BUNDLE_ID: this.hostBundleId,
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    let earlyExitMessage: string | null = null;
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      for (const line of chunk.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        this.stderrLines.push(trimmed);
        if (this.stderrLines.length > STDERR_RING_LIMIT) {
          this.stderrLines.shift();
        }
      }
    });

    child.once("exit", (code, sig) => {
      if (this.child === child) {
        this.child = null;
      }
      const tail = this.stderrLines.slice(-6).join(" | ");
      earlyExitMessage = `cua-driver 退出（code=${String(code)}, signal=${String(sig)}）${tail ? `：${tail}` : ""}`;
      if (!this.disposed) {
        this.onExit?.(earlyExitMessage);
      }
    });

    child.once("error", (error) => {
      if (this.child === child) {
        this.child = null;
      }
      earlyExitMessage = `无法启动 cua-driver（${this.binaryPath}）：${error.message}`;
    });

    const deadline = Date.now() + this.startupTimeoutMs;
    while (Date.now() < deadline) {
      if (this.disposed) {
        await this.stopChild();
        throw new CuaDriverClientError(
          "unavailable",
          "cua-driver 管理器已关闭。",
        );
      }
      if (earlyExitMessage) {
        throw new CuaDriverClientError("unavailable", earlyExitMessage);
      }
      try {
        const meta = await this.client.metadata({
          timeoutMs: HANDSHAKE_PROBE_TIMEOUT_MS,
        });
        return meta;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
      }
    }

    const tail = this.stderrLines.slice(-6).join(" | ");
    await this.stopChild();
    throw new CuaDriverClientError(
      "timeout",
      `cua-driver 在 ${this.startupTimeoutMs}ms 内未就绪${tail ? `：${tail}` : ""}`,
    );
  }

  private async stopChild(): Promise<void> {
    if (this.closePromise) {
      return this.closePromise;
    }
    this.closePromise = (async () => {
      const child = this.child;
      if (!child) return;
      try {
        await this.client.shutdown({ timeoutMs: SHUTDOWN_RPC_TIMEOUT_MS });
      } catch {
        // 忽略关闭握手错误，改为关闭 stdin 通道触发宿主机存活退出。
      }
      try {
        child.stdin?.end();
      } catch {
        // ignore
      }
      if (child.exitCode === null && !child.killed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {
              // ignore
            }
            resolve();
          }, AGENT_GOVERNANCE_DEFAULTS.processKillGraceMs);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      if (this.child === child) {
        this.child = null;
      }
      if (process.platform !== "win32") {
        try {
          rmSync(this.endpoint, { force: true });
        } catch {
          // ignore
        }
      }
    })().finally(() => {
      this.closePromise = null;
    });
    return this.closePromise;
  }
}
