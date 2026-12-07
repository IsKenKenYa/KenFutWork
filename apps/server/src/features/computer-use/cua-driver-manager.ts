import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import {
  type CuaDaemonPermissionPromptResult,
  CuaDriverClient,
  CuaDriverClientError,
  type CuaDriverMetadata,
  type CuaRawToolResult,
} from "./cua-driver-client.js";
import {
  applyCuaDriverConfigPatch,
  buildDriverSetConfigArgs,
  type CuaDriverConfig,
  type CuaDriverConfigPatch,
  hasDriverSetConfigOverrides,
  loadPersistedCuaDriverState,
  mergeLiveDriverConfigSnapshot,
  requiresDriverRestartForConfigPatch,
  resolveCuaDriverConfigFile,
  savePersistedCuaDriverConfig,
} from "./cua-driver-config.js";
import {
  isCuaProcessAlive,
  READ_ONLY_RETRY_TOOLS,
  readCuaDriverPidFile,
  removeFileQuietly,
  spawnAndAwaitCuaDaemon,
  terminateDirectChild,
  terminateStandaloneHelperApp,
} from "./cua-driver-launcher.js";
import {
  resolveCuaDriverAppBundle,
  resolveCuaHostBundleId,
} from "./cua-driver-location.js";

const READY_POLL_MS = AGENT_GOVERNANCE_DEFAULTS.computerUseInputDelayMs;
const HANDSHAKE_PROBE_TIMEOUT_MS =
  AGENT_GOVERNANCE_DEFAULTS.localServiceStartupPollMs;
const SHUTDOWN_RPC_TIMEOUT_MS = AGENT_GOVERNANCE_DEFAULTS.processYieldMs;

export interface CuaDriverManagerOptions {
  binaryPath: string;
  helperAppPath?: string | undefined;
  endpoint: string;
  hostBundleId?: string | undefined;
  requestTimeoutMs?: number | (() => number) | undefined;
  startupTimeoutMs?: number | undefined;
  overlayEnabled?: boolean | undefined;
  overlayStateFile?: string | undefined;
  configStateFile?: string | undefined;
  onExit?: ((reason: string) => void) | undefined;
}

export class CuaDriverManager {
  readonly endpoint: string;
  readonly client: CuaDriverClient;
  private readonly binaryPath: string;
  private readonly helperAppPath: string | undefined;
  private readonly pidFile: string;
  private readonly hostBundleId: string;
  private readonly requestTimeoutMs: () => number;
  private readonly startupTimeoutMs: number;
  private config: CuaDriverConfig;
  private pendingDriverReset = false;
  private readonly configStateFile?: string | undefined;
  private readonly onExit?: ((reason: string) => void) | undefined;

  private child: ChildProcess | null = null;
  private daemonRunning = false;
  private daemonPid: number | null = null;
  private startPromise: Promise<CuaDriverMetadata> | null = null;
  private closePromise: Promise<void> | null = null;
  private configUpdateQueue: Promise<void> = Promise.resolve();
  private stderrLines: string[] = [];
  private activeSessionIds = new Set<string>();
  private restartGeneration = 0;
  private disposed = false;

  constructor(options: CuaDriverManagerOptions) {
    this.binaryPath = options.binaryPath;
    this.helperAppPath =
      options.helperAppPath !== undefined
        ? options.helperAppPath || undefined
        : resolveCuaDriverAppBundle(options.binaryPath);
    this.endpoint = options.endpoint;
    this.pidFile = `${this.endpoint}.pid`;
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
    this.configStateFile =
      options.configStateFile ??
      (options.overlayStateFile
        ? resolveCuaDriverConfigFile(options.overlayStateFile)
        : undefined);
    const loadedState = loadPersistedCuaDriverState(
      this.configStateFile,
      options.overlayStateFile,
    );
    this.pendingDriverReset = loadedState.pendingDriverReset;
    this.config =
      options.overlayEnabled !== undefined
        ? applyCuaDriverConfigPatch(loadedState.config, {
            overlayEnabled: options.overlayEnabled,
          })
        : loadedState.config;
    this.onExit = options.onExit;
    this.client = new CuaDriverClient(this.endpoint);
  }

  get isRunning(): boolean {
    if (this.helperAppPath && process.platform === "darwin") {
      if (!this.daemonRunning) return false;
      const pid = this.daemonPid ?? readCuaDriverPidFile(this.pidFile);
      if (pid) {
        this.daemonPid = pid;
        if (!isCuaProcessAlive(pid)) {
          this.daemonRunning = false;
          this.daemonPid = null;
          return false;
        }
      }
      return true;
    }
    return (
      this.child !== null && this.child.exitCode === null && !this.child.killed
    );
  }

  get isStandaloneHelperApp(): boolean {
    return Boolean(this.helperAppPath && process.platform === "darwin");
  }

  get isOverlayEnabled(): boolean {
    return this.config.overlayEnabled;
  }

  get currentConfig(): CuaDriverConfig {
    return {
      ...this.config,
      cursorEffects: { ...this.config.cursorEffects },
    };
  }

  async getConfig(options?: { live?: boolean }): Promise<CuaDriverConfig> {
    if (options?.live !== false && this.isRunning) {
      try {
        const raw = await this.call(
          "get_config",
          {},
          { timeoutMs: this.requestTimeoutMs() },
        );
        return mergeLiveDriverConfigSnapshot(
          this.currentConfig,
          raw.structuredContent,
        );
      } catch {
        // 读取活配置失败时退回已持久化的配置视图。
      }
    }
    return this.currentConfig;
  }

  private async notifyCursorOverlay(enabled: boolean): Promise<void> {
    for (const session of this.activeSessionIds) {
      await this.client
        .call(
          "set_agent_cursor_enabled",
          { session, enabled },
          { sessionId: session, timeoutMs: this.requestTimeoutMs() },
        )
        .catch(() => {
          // 个别会话已结束时跳过。
        });
    }
  }

  async updateConfig(patch: CuaDriverConfigPatch): Promise<CuaDriverConfig> {
    let updated!: CuaDriverConfig;
    const task = this.configUpdateQueue.then(async () => {
      updated = await this.applyConfigUpdate(patch);
    });
    this.configUpdateQueue = task.catch(() => {});
    await task;
    return updated;
  }

  private async applyConfigUpdate(
    patch: CuaDriverConfigPatch,
  ): Promise<CuaDriverConfig> {
    const previous = this.currentConfig;
    const next = applyCuaDriverConfigPatch(previous, patch, process.platform);
    const shouldResetDriver =
      Boolean(patch.resetDefaults) || this.pendingDriverReset;
    savePersistedCuaDriverConfig(this.configStateFile, next, shouldResetDriver);
    const needsRestart =
      this.isRunning && requiresDriverRestartForConfigPatch(previous, next);
    this.config = next;
    this.pendingDriverReset = shouldResetDriver;
    if (!this.isRunning) return this.currentConfig;
    if (!next.overlayEnabled && previous.overlayEnabled) {
      await this.notifyCursorOverlay(false);
    }
    if (needsRestart) {
      await this.restart();
      if (next.overlayEnabled && !previous.overlayEnabled) {
        await this.notifyCursorOverlay(true);
      }
      return this.currentConfig;
    }
    await this.call(
      "set_config",
      buildDriverSetConfigArgs(next, process.platform, {
        resetMotion: Boolean(patch.resetCursorMotion || patch.resetDefaults),
        resetDefaults: shouldResetDriver,
      }),
      { timeoutMs: this.requestTimeoutMs() },
    );
    this.clearPendingResetPersisted();
    return this.currentConfig;
  }

  private clearPendingResetPersisted(): void {
    if (!this.pendingDriverReset) return;
    this.pendingDriverReset = false;
    try {
      savePersistedCuaDriverConfig(this.configStateFile, this.config, false);
    } catch {
      // ignore
    }
  }

  private removeSocketEndpoint(): void {
    if (process.platform === "win32") return;
    removeFileQuietly(this.endpoint);
    removeFileQuietly(this.pidFile);
  }

  async requestPermissions(
    permission?: "accessibility" | "screen_recording",
  ): Promise<CuaDaemonPermissionPromptResult> {
    await this.ensureStarted();
    return this.client.requestPermissions({
      ...(permission ? { permission } : {}),
      timeoutMs: this.requestTimeoutMs(),
    });
  }

  private async cleanupStaleEndpoint(): Promise<void> {
    if (process.platform === "win32") return;
    mkdirSync(dirname(this.endpoint), { recursive: true });
    if (!existsSync(this.endpoint)) return;
    await this.client
      .shutdown({ timeoutMs: HANDSHAKE_PROBE_TIMEOUT_MS })
      .catch(() => {});
    this.removeSocketEndpoint();
  }

  get generation(): number {
    return this.restartGeneration;
  }

  async ensureStarted(signal?: AbortSignal): Promise<CuaDriverMetadata> {
    this.assertNotDisposed();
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
    if (sessionId) this.activeSessionIds.add(sessionId);
    const invokeOpts = {
      sessionId,
      timeoutMs: options?.timeoutMs ?? this.requestTimeoutMs(),
      signal: options?.signal,
    };
    try {
      return await this.client.call(name, args, invokeOpts);
    } catch (error) {
      if (!(error instanceof CuaDriverClientError)) throw error;
      if (error.code === "aborted" && !this.disposed) {
        if (name === "run_steps" || name === "run_script") {
          await this.restart().catch(() => {});
        } else if (sessionId) {
          await this.endSession(sessionId).catch(() => {});
        }
        throw error;
      }
      if (error.code === "disconnected" || error.code === "unavailable") {
        const canRetry =
          !options?.signal?.aborted &&
          !this.disposed &&
          (error.code === "unavailable" || READ_ONLY_RETRY_TOOLS.has(name));
        await this.stopChild();
        if (canRetry) {
          await this.ensureStarted(options?.signal);
          return this.client.call(name, args, invokeOpts);
        }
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
    await this.updateConfig({ overlayEnabled: enabled });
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

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new CuaDriverClientError(
        "unavailable",
        "cua-driver 管理器已关闭。",
      );
    }
  }

  private async syncConfigOnStartup(): Promise<void> {
    if (!this.pendingDriverReset && !hasDriverSetConfigOverrides(this.config)) {
      return;
    }
    const resetDefaults = this.pendingDriverReset;
    await this.client
      .call(
        "set_config",
        buildDriverSetConfigArgs(this.config, process.platform, {
          resetMotion: resetDefaults,
          resetDefaults,
        }),
        { timeoutMs: this.requestTimeoutMs() },
      )
      .then(() => {
        if (resetDefaults) this.clearPendingResetPersisted();
      })
      .catch(() => {});
  }

  private async launchDaemon(): Promise<CuaDriverMetadata> {
    this.assertNotDisposed();
    await this.cleanupStaleEndpoint();
    this.assertNotDisposed();
    this.restartGeneration += 1;
    this.stderrLines = [];
    this.daemonRunning = false;
    this.daemonPid = null;

    const meta = await spawnAndAwaitCuaDaemon({
      standaloneHelper: this.isStandaloneHelperApp,
      helperAppPath: this.helperAppPath,
      binaryPath: this.binaryPath,
      endpoint: this.endpoint,
      pidFile: this.pidFile,
      hostBundleId: this.hostBundleId,
      config: this.config,
      stderrLines: this.stderrLines,
      startupTimeoutMs: this.startupTimeoutMs,
      pollIntervalMs: READY_POLL_MS,
      onDirectChild: (child) => {
        this.child = child;
      },
      onDirectExit: (exitedChild, msg) => {
        if (this.child === exitedChild) this.child = null;
        if (!this.disposed) this.onExit?.(msg);
      },
      isDisposed: () => this.disposed,
      stopAndAssertNotDisposed: async () => {
        await this.stopChild();
        this.assertNotDisposed();
        throw new CuaDriverClientError(
          "unavailable",
          "cua-driver 管理器已关闭。",
        );
      },
      probeMetadata: () =>
        this.client.metadata({ timeoutMs: HANDSHAKE_PROBE_TIMEOUT_MS }),
      onReady: (pid) => {
        if (this.isStandaloneHelperApp) {
          this.daemonRunning = true;
          this.daemonPid = pid;
        }
      },
      onFailureCleanup: async (pid) => {
        if (this.isStandaloneHelperApp) this.daemonPid = pid;
        await this.stopChild();
      },
      onErrorUnavailable: (msg) => new CuaDriverClientError("unavailable", msg),
      onErrorTimeout: (msg) => new CuaDriverClientError("timeout", msg),
    });
    await this.syncConfigOnStartup();
    return meta;
  }

  private async stopChild(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closePromise = (async () => {
      if (this.isStandaloneHelperApp) {
        const pid = this.daemonPid ?? readCuaDriverPidFile(this.pidFile);
        this.daemonRunning = false;
        this.daemonPid = null;
        await terminateStandaloneHelperApp({
          pid,
          endpoint: this.endpoint,
          shutdownRpc: () =>
            this.client
              .shutdown({ timeoutMs: SHUTDOWN_RPC_TIMEOUT_MS })
              .catch(() => {}),
          graceMs: AGENT_GOVERNANCE_DEFAULTS.processKillGraceMs,
          cleanupFiles: () => this.removeSocketEndpoint(),
        });
        return;
      }
      const child = this.child;
      if (!child) return;
      await this.client
        .shutdown({ timeoutMs: SHUTDOWN_RPC_TIMEOUT_MS })
        .catch(() => {});
      await terminateDirectChild(
        child,
        AGENT_GOVERNANCE_DEFAULTS.processKillGraceMs,
      );
      if (this.child === child) this.child = null;
      this.removeSocketEndpoint();
    })().finally(() => {
      this.closePromise = null;
    });
    return this.closePromise;
  }
}
