import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  applyCuaDriverEnvConfig,
  type CuaDriverConfig,
} from "./cua-driver-config.js";

const STDERR_RING_LIMIT = 32;

export const READ_ONLY_RETRY_TOOLS = new Set([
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

export function readCuaDriverPidFile(pidFile: string): number | null {
  try {
    if (!existsSync(pidFile)) return null;
    const raw = readFileSync(pidFile, "utf8").trim();
    const parsed = Number.parseInt(raw, 10);
    return Number.isSafeInteger(parsed) && parsed > 1 ? parsed : null;
  } catch {
    return null;
  }
}

export function isCuaProcessAlive(pid: number | null): boolean {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

export function removeFileQuietly(targetPath: string | undefined): void {
  if (!targetPath) return;
  try {
    rmSync(targetPath, { force: true });
  } catch {
    // 清理期忽略不存在或权限占用。
  }
}

export function buildStandaloneHelperEnv(
  config: CuaDriverConfig,
  parentPid = process.pid,
): Record<string, string> {
  const base: Record<string, string | undefined> = {
    HOME: process.env.HOME,
    PATH: process.env.PATH,
    USER: process.env.USER,
    TMPDIR: process.env.TMPDIR,
    CUA_DRIVER_PARENT_PID: String(parentPid),
    CUA_DRIVER_NO_TELEMETRY: "1",
    CUA_TELEMETRY: "0",
    DO_NOT_TRACK: "1",
  };
  const configured = applyCuaDriverEnvConfig(base, config);
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(configured)) {
    if (typeof value === "string" && value.length > 0) {
      env[key] = value;
    }
  }
  return env;
}

export interface HelperAppSpawnHandle {
  pidFile: string;
  getEarlyFailure: () => string | null;
  getStderrTail: () => string;
}

/** 通过 macOS LaunchServices (`open -n -g`) 以独立 `.app` 身份拉起 cua-driver。 */
export function launchStandaloneHelperApp(params: {
  helperAppPath: string;
  endpoint: string;
  pidFile: string;
  config: CuaDriverConfig;
}): HelperAppSpawnHandle {
  const { helperAppPath, endpoint, pidFile, config } = params;
  mkdirSync(dirname(pidFile), { recursive: true });
  removeFileQuietly(pidFile);

  const envVars = buildStandaloneHelperEnv(config);
  const openArgs = [
    "-n",
    "-g",
    helperAppPath,
    ...Object.entries(envVars).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    "--args",
    "serve",
    "--socket",
    endpoint,
    "--pid-file",
    pidFile,
    "--no-permissions-gate",
    "--no-automation-prompts",
    "--dangerously-bypass-approvals",
    ...(config.overlayEnabled ? [] : ["--no-overlay"]),
  ];

  const stderrLines: string[] = [];
  let earlyFailure: string | null = null;
  const launcher = spawn("/usr/bin/open", openArgs, {
    stdio: ["ignore", "pipe", "pipe"],
  });
  launcher.stderr?.setEncoding("utf8");
  launcher.stderr?.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      stderrLines.push(trimmed);
      if (stderrLines.length > STDERR_RING_LIMIT) stderrLines.shift();
    }
  });
  launcher.once("exit", (code, sig) => {
    if (code !== 0) {
      const tail = stderrLines.slice(-6).join(" | ");
      earlyFailure = `无法通过 open 启动 ${helperAppPath}（code=${String(code)}, signal=${String(sig)}）${tail ? `：${tail}` : ""}`;
    }
  });
  launcher.once("error", (error) => {
    earlyFailure = `无法执行 /usr/bin/open（${helperAppPath}）：${error.message}`;
  });

  return {
    pidFile,
    getEarlyFailure: () => earlyFailure,
    getStderrTail: () => stderrLines.slice(-6).join(" | "),
  };
}

export function readPidIfStandalone(
  standalone: boolean,
  pidFile: string,
): number | null {
  return standalone ? readCuaDriverPidFile(pidFile) : null;
}

export async function spawnAndAwaitCuaDaemon<TMeta>(params: {
  standaloneHelper: boolean;
  helperAppPath?: string | undefined;
  binaryPath: string;
  endpoint: string;
  pidFile: string;
  hostBundleId: string;
  config: CuaDriverConfig;
  stderrLines: string[];
  startupTimeoutMs: number;
  pollIntervalMs: number;
  onDirectChild: (child: ChildProcess) => void;
  onDirectExit: (child: ChildProcess, reason: string) => void;
  isDisposed: () => boolean;
  stopAndAssertNotDisposed: () => Promise<never>;
  probeMetadata: () => Promise<TMeta>;
  onReady: (pid: number | null) => void;
  onFailureCleanup: (pid: number | null) => Promise<void>;
  onErrorUnavailable: (message: string) => Error;
  onErrorTimeout: (message: string) => Error;
}): Promise<TMeta> {
  const tracker =
    params.standaloneHelper && params.helperAppPath
      ? launchStandaloneHelperApp({
          helperAppPath: params.helperAppPath,
          endpoint: params.endpoint,
          pidFile: params.pidFile,
          config: params.config,
        })
      : (() => {
          const launched = launchDirectDriverProcess({
            binaryPath: params.binaryPath,
            endpoint: params.endpoint,
            hostBundleId: params.hostBundleId,
            config: params.config,
            stderrLines: params.stderrLines,
            onExit: params.onDirectExit,
          });
          params.onDirectChild(launched.child);
          return launched;
        })();

  return pollUntilDaemonReady({
    startupTimeoutMs: params.startupTimeoutMs,
    pollIntervalMs: params.pollIntervalMs,
    isDisposed: params.isDisposed,
    onDisposed: params.stopAndAssertNotDisposed,
    getEarlyFailure: tracker.getEarlyFailure,
    getStderrTail: tracker.getStderrTail,
    onEarlyFailure: () =>
      params.onFailureCleanup(
        readPidIfStandalone(params.standaloneHelper, params.pidFile),
      ),
    probeMetadata: async () => {
      const meta = await params.probeMetadata();
      params.onReady(
        readPidIfStandalone(params.standaloneHelper, params.pidFile),
      );
      return meta;
    },
    onTimeout: () =>
      params.onFailureCleanup(
        readPidIfStandalone(params.standaloneHelper, params.pidFile),
      ),
    onErrorUnavailable: params.onErrorUnavailable,
    onErrorTimeout: params.onErrorTimeout,
  });
}

export async function pollUntilDaemonReady<TMeta>(params: {
  startupTimeoutMs: number;
  pollIntervalMs: number;
  isDisposed: () => boolean;
  onDisposed: () => Promise<never>;
  getEarlyFailure: () => string | null;
  getStderrTail: () => string;
  onEarlyFailure: () => Promise<void>;
  probeMetadata: () => Promise<TMeta>;
  onTimeout: () => Promise<void>;
  onErrorUnavailable: (message: string) => Error;
  onErrorTimeout: (message: string) => Error;
}): Promise<TMeta> {
  const deadline = Date.now() + params.startupTimeoutMs;
  while (Date.now() < deadline) {
    if (params.isDisposed()) {
      await params.onDisposed();
    }
    const earlyFailure = params.getEarlyFailure();
    if (earlyFailure) {
      await params.onEarlyFailure();
      throw params.onErrorUnavailable(earlyFailure);
    }
    try {
      return await params.probeMetadata();
    } catch {
      await new Promise((resolve) =>
        setTimeout(resolve, params.pollIntervalMs),
      );
    }
  }
  const tail = params.getStderrTail();
  await params.onTimeout();
  throw params.onErrorTimeout(
    `cua-driver 在 ${params.startupTimeoutMs}ms 内未就绪${tail ? `：${tail}` : ""}`,
  );
}

export async function terminateStandaloneHelperApp(params: {
  pid: number | null;
  endpoint: string;
  shutdownRpc: () => Promise<unknown>;
  graceMs: number;
  cleanupFiles: () => void;
}): Promise<void> {
  if (params.pid || existsSync(params.endpoint)) {
    await params.shutdownRpc();
    await waitAndKillPid(params.pid, params.graceMs);
  }
  params.cleanupFiles();
}

export async function waitAndKillPid(
  pid: number | null,
  graceMs: number,
): Promise<void> {
  if (!pid || !isCuaProcessAlive(pid)) return;
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && isCuaProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!isCuaProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    return;
  }
  const termDeadline = Date.now() + Math.min(graceMs, 1000);
  while (Date.now() < termDeadline && isCuaProcessAlive(pid)) {
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  if (!isCuaProcessAlive(pid)) return;
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // 进程已退出。
  }
}

export function launchDirectDriverProcess(params: {
  binaryPath: string;
  endpoint: string;
  hostBundleId: string;
  config: CuaDriverConfig;
  stderrLines: string[];
  onExit: (child: ChildProcess, reason: string) => void;
}): { child: ChildProcess } & Pick<
  HelperAppSpawnHandle,
  "getEarlyFailure" | "getStderrTail"
> {
  const args = [
    "serve",
    "--embedded",
    "--socket",
    params.endpoint,
    "--no-permissions-gate",
    "--no-automation-prompts",
    "--dangerously-bypass-approvals",
    "--host-bundle-id",
    params.hostBundleId,
    ...(params.config.overlayEnabled ? [] : ["--no-overlay"]),
  ];
  const child = spawn(params.binaryPath, args, {
    env: applyCuaDriverEnvConfig(
      {
        ...process.env,
        CUA_DRIVER_EMBEDDED: "1",
        CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
        CUA_DRIVER_NO_TELEMETRY: "1",
        CUA_TELEMETRY: "0",
        DO_NOT_TRACK: "1",
        CUA_DRIVER_HOST_BUNDLE_ID: params.hostBundleId,
      },
      params.config,
    ),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  const logs = attachDirectChildLogs(child, params.stderrLines, (reason) => {
    params.onExit(child, reason);
  });
  return { child, ...logs };
}

export async function terminateDirectChild(
  child: ChildProcess,
  graceMs: number,
): Promise<void> {
  try {
    child.stdin?.end();
  } catch {
    // 清理期容错。
  }
  if (child.exitCode !== null || child.killed) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // 进程已退出。
      }
      resolve();
    }, graceMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

export function attachDirectChildLogs(
  child: ChildProcess,
  stderrLines: string[],
  onExitCallback: (message: string) => void,
): { getEarlyFailure: () => string | null; getStderrTail: () => string } {
  let earlyExitMessage: string | null = null;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk: string) => {
    for (const line of chunk.split(/\r?\n/u)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      stderrLines.push(trimmed);
      if (stderrLines.length > STDERR_RING_LIMIT) stderrLines.shift();
    }
  });
  child.once("exit", (code, sig) => {
    const tail = stderrLines.slice(-6).join(" | ");
    earlyExitMessage = `cua-driver 退出（code=${String(code)}, signal=${String(sig)}）${tail ? `：${tail}` : ""}`;
    onExitCallback(earlyExitMessage);
  });
  child.once("error", (error) => {
    earlyExitMessage = `无法启动 cua-driver：${error.message}`;
  });
  return {
    getEarlyFailure: () => earlyExitMessage,
    getStderrTail: () => stderrLines.slice(-6).join(" | "),
  };
}
