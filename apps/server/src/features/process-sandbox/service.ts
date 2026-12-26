import { type ChildProcess, fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isSea } from "node:sea";
import { fileURLToPath } from "node:url";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";
import {
  executionEnvironment,
  nativeToolchainOverrides,
} from "./environment.js";
import { HelperLifecycle } from "./helper-lifecycle.js";
import { LiveOutputConsumer } from "./live-output.js";
import { createProjectReadLease } from "./project-read-lease.js";
import type { HelperRequest, HelperResponse } from "./protocol.js";
import { createProcessRestoreCoordinator } from "./restore-barrier.js";
import {
  spawnWithCancellation,
  waitForSpawnAdmission,
} from "./spawn-cancellation.js";
import type {
  ManagedProcessSnapshot,
  ManagedStdioProcess,
  ManagedTerminalProcess,
  ProcessExit,
  ProcessOutput,
  ProcessOutputStream,
  ProcessPtySpawnRequest,
  ProcessSandbox,
  ProcessSandboxOptions,
  ProcessSpawnRequest,
  ProjectReadProcessLease,
  SandboxProcessRequest,
  SandboxProcessSnapshot,
} from "./types.js";
import { ProcessSandboxError } from "./types.js";

type RpcInput = HelperRequest extends infer Request
  ? Request extends HelperRequest
    ? Omit<Request, "id">
    : never
  : never;

class TaskConnection<
  Snapshot extends SandboxProcessSnapshot = ManagedProcessSnapshot,
> {
  private readonly child: ChildProcess;
  private readonly pending = new Map<
    string,
    { resolve: (value: unknown) => void; reject: (error: unknown) => void }
  >();
  readonly snapshots = new Map<string, Snapshot>();
  private closed = false;
  private readonly lifecycle: HelperLifecycle;
  private closePromise: Promise<void> | undefined;
  private readonly closeGraceMs: number;
  private helperHasClosed = false;
  private settleHelperClosed: (() => void) | undefined;
  private readonly helperClosed = new Promise<void>((resolve) => {
    this.settleHelperClosed = resolve;
  });
  private readonly liveOutput = new Map<string, LiveOutputConsumer>();

  constructor(
    private readonly options: ProcessSandboxOptions,
    initial: SandboxProcessRequest,
  ) {
    const development = import.meta.url.endsWith(".ts");
    const helper =
      options.helperPath ??
      fileURLToPath(
        new URL(
          development ? "./task-helper.ts" : "./task-helper.js",
          import.meta.url,
        ),
      );
    if (isSea() && (!options.nodePath || options.nodePath === process.execPath))
      throw new ProcessSandboxError(
        "enforcement_unavailable",
        "SEA 服务必须配置随包的独立 Node binary，不能拿服务本体启动 helper。",
      );
    this.closeGraceMs = initial.limits.killGraceMs;
    this.lifecycle = new HelperLifecycle(
      options.captureRoot,
      initial.scope,
      initial.limits.previewMaxChars,
      () => this.snapshots.values(),
    );
    this.child = fork(helper, [], {
      execPath: options.nodePath ?? process.execPath,
      execArgv:
        options.helperExecArgv ??
        (helper.endsWith(".ts")
          ? ["--import", import.meta.resolve("tsx")]
          : []),
      cwd: initial.scope.rootDirectory,
      env: executionEnvironment(
        process.env,
        nativeToolchainOverrides(process.env),
      ),
      stdio: ["ignore", "ignore", "pipe", "ipc"],
      serialization: "advanced",
    });
    this.child.stderr?.on("data", (data: Buffer) =>
      this.lifecycle.stderr(data),
    );
    this.child.on("message", (message: HelperResponse) =>
      this.receive(message),
    );
    this.child.on("error", (error) => {
      this.lifecycle.observe({ kind: "error", error }, this.child.pid);
      this.disconnect();
    });
    this.child.on("exit", (code, signal) => {
      this.lifecycle.observe({ kind: "exit", code, signal }, this.child.pid);
      this.disconnect();
    });
    this.child.on("disconnect", () => {
      this.lifecycle.observe({ kind: "disconnect" }, this.child.pid);
      this.disconnect();
    });
    this.child.on("close", (code, signal) => {
      this.lifecycle.observe({ kind: "close", code, signal }, this.child.pid);
      this.disconnect();
      this.helperHasClosed = true;
      this.settleHelperClosed?.();
    });
  }

  private receive(message: HelperResponse): void {
    if ("event" in message) {
      if (message.event === "pty-output" || message.event === "stdio-output") {
        this.outputConsumer(
          message.processId,
          message.event === "stdio-output" ? message.stream : undefined,
        ).receive(message);
        return;
      }
      this.snapshots.set(message.snapshot.id, message.snapshot as Snapshot);
      if (message.snapshot.ownerTaskId !== undefined)
        this.options.onSnapshot?.(structuredClone(message.snapshot));
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) return;
    this.pending.delete(message.id);
    if (message.ok) pending.resolve(message.value);
    else
      pending.reject(
        new ProcessSandboxError(
          message.error.code as ProcessSandboxError["code"],
          message.error.message,
        ),
      );
  }

  outputConsumer(
    processId: string,
    stream?: ProcessOutputStream,
  ): LiveOutputConsumer {
    const key = JSON.stringify([processId, stream ?? "terminal"]);
    let consumer = this.liveOutput.get(key);
    if (!consumer) {
      consumer = new LiveOutputConsumer(
        (sequence) =>
          this.rpc({
            method: "outputack",
            processId,
            sequence,
            ...(stream ? { stream } : {}),
          }),
        () =>
          this.rpc({
            method: "stop",
            processId,
            reason: "output_consumer_failed",
          }),
        (active) =>
          this.rpc({
            method: "outputreader",
            processId,
            active,
            ...(stream ? { stream } : {}),
          }),
      );
      this.liveOutput.set(key, consumer);
    }
    return consumer;
  }

  async initialize(initial: SandboxProcessRequest): Promise<unknown> {
    const probeTimeoutMs = this.options.resolveProbeTimeoutMs
      ? await this.options.resolveProbeTimeoutMs(initial.scope.instanceId)
      : AGENT_GOVERNANCE_DEFAULTS.sandboxProbeTimeoutMs;
    if (this.closePromise)
      throw new ProcessSandboxError("process_closed", "命令助手正在关闭。");
    return this.rpc({
      method: "initialize",
      ...("kind" in initial.scope
        ? { projectOwner: initial.scope }
        : { taskId: initial.scope.taskId }),
      initial,
      options: {
        probeTimeoutMs,
        captureRoot: this.options.captureRoot,
        network: this.options.network,
        ...(this.options.runtimeReadRoots
          ? { runtimeReadRoots: this.options.runtimeReadRoots }
          : {}),
        ...(this.options.runtimePathAdditions
          ? { runtimePathAdditions: this.options.runtimePathAdditions }
          : {}),
        ...(this.options.windowsBrokerPath
          ? { windowsBrokerPath: this.options.windowsBrokerPath }
          : {}),
      },
    });
  }

  async rpc(input: RpcInput): Promise<unknown> {
    if (this.closed || !this.child.connected) throw this.lifecycle.failure();
    const id = randomUUID();
    const promise = new Promise<unknown>((resolve, reject) =>
      this.pending.set(id, { resolve, reject }),
    );
    this.child.send({ ...input, id }, (error) => {
      if (!error) return;
      this.pending
        .get(id)
        ?.reject(new ProcessSandboxError("spawn_failed", error.message));
      this.pending.delete(id);
    });
    return promise;
  }

  close(reason: string): Promise<void> {
    this.closePromise ??= (async () => {
      if (!this.lifecycle.closeAcknowledged) {
        await this.rpc({ method: "close", reason });
        this.lifecycle.acknowledgeClose();
      }
      await this.finishHelperClose();
      await this.lifecycle.finalizeProjectClose();
    })().catch((error: unknown) => {
      this.closePromise = undefined;
      throw error;
    });
    return this.closePromise;
  }

  /** 只有真实关闭ACK后才进入此收尾；不能用helper退出反推命令范围已清空。 */
  private async finishHelperClose(): Promise<void> {
    if (await this.helperClosedWithinGrace()) return;
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (!this.helperHasClosed) this.child.kill(signal);
      if (await this.helperClosedWithinGrace()) return;
    }
    throw this.lifecycle.failure();
  }

  private helperClosedWithinGrace(): Promise<boolean> {
    if (this.helperHasClosed) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => resolve(this.helperHasClosed),
        this.closeGraceMs,
      );
      void this.helperClosed.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  private disconnect(): void {
    this.closed = true;
    for (const pending of this.pending.values())
      pending.reject(this.lifecycle.failure());
    this.pending.clear();
  }
}

interface TaskEntry {
  connection: Promise<TaskConnection>;
  initialized: Promise<unknown>;
  initializedError?: Error;
  generation: number;
  instanceId: string;
  projectId: string;
  rootDirectory: string;
  phase: "ready" | "revoking" | "failed" | "closed";
  closeConfirmed: boolean;
  barrier: Promise<void>;
}

function validateRequest(request: SandboxProcessRequest): void {
  if (
    request.runtimeReadRoots?.some(
      (root) => !isAbsolute(root) || root.includes("\0"),
    )
  )
    throw new ProcessSandboxError(
      "invalid_process_request",
      "运行时读取根必须是可信 Provider 指定的绝对目录。",
    );
  if (request.stdio && (!request.argv || request.pty))
    throw new ProcessSandboxError(
      "invalid_process_request",
      "完整 stdio 必须使用精确 argv，不能混用 PTY。",
    );
  const tokens = request.argv
    ? [request.argv.executable, ...request.argv.args]
    : [request.command ?? ""];
  if (
    Boolean(request.argv) === Boolean(request.command) ||
    !tokens[0]?.trim() ||
    tokens.some((token) => token.includes("\0")) ||
    !request.agentId ||
    !request.invocationId
  ) {
    throw new ProcessSandboxError(
      "invalid_process_request",
      "命令或执行身份无效。",
    );
  }
  if (
    request.pty &&
    (!request.argv ||
      !Number.isSafeInteger(request.pty.cols) ||
      request.pty.cols < 2 ||
      !Number.isSafeInteger(request.pty.rows) ||
      request.pty.rows < 1)
  )
    throw new ProcessSandboxError(
      "invalid_process_request",
      "PTY 必须使用精确 argv 与有效列行尺寸。",
    );
  // Win32 COORD is signed 16-bit; native capability checks still decide actual support.
  if (
    process.platform === "win32" &&
    request.pty &&
    (request.pty.cols > 0x7fff || request.pty.rows > 0x7fff)
  )
    throw new ProcessSandboxError(
      "invalid_process_request",
      "ConPTY 尺寸超出 COORD 范围。",
    );
  for (const value of Object.values(request.limits)) {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new ProcessSandboxError(
        "invalid_process_request",
        "进程治理限额必须是正整数。",
      );
  }
  if (
    request.timeoutMs !== undefined &&
    request.timeoutMs !== null &&
    (!Number.isSafeInteger(request.timeoutMs) || request.timeoutMs <= 0)
  ) {
    throw new ProcessSandboxError(
      "invalid_process_request",
      "命令 deadline 必须是正整数或 null。",
    );
  }
}

export function createProcessSandbox(
  options: ProcessSandboxOptions,
): ProcessSandbox {
  const tasks = new Map<string, TaskEntry>();
  const projectLeases = new Set<ProjectReadProcessLease>();
  const restore = createProcessRestoreCoordinator();
  const closedTasks = new Map<string, number>();
  const minimumGenerations = new Map<string, number>();
  let closed = false;

  const rejectStaleGeneration = (taskId: string, generation: number): void => {
    const floor = Math.max(
      tasks.get(taskId)?.generation ?? 0,
      minimumGenerations.get(taskId) ?? 0,
      closedTasks.get(taskId) ?? 0,
    );
    if (generation < floor)
      throw new ProcessSandboxError(
        "scope_revoked",
        "旧代际操作不能影响新的 Task 执行范围。",
      );
  };

  const ensureTask = (request: ProcessSpawnRequest): TaskEntry => {
    if (closed)
      throw new ProcessSandboxError("process_closed", "Task 执行资源已关闭。");
    const closedAt = closedTasks.get(request.scope.taskId);
    if (closedAt !== undefined) {
      if (request.scope.generation <= closedAt)
        throw new ProcessSandboxError(
          "process_closed",
          "旧代际 Task 执行资源已关闭。",
        );
      const previous = tasks.get(request.scope.taskId);
      if (previous && !previous.closeConfirmed)
        throw new ProcessSandboxError(
          "stop_unconfirmed",
          "旧 Task 执行范围尚未确认关闭，不能重开 helper。",
        );
      tasks.delete(request.scope.taskId);
      closedTasks.delete(request.scope.taskId);
    }
    if (
      request.scope.generation <
      (minimumGenerations.get(request.scope.taskId) ?? request.scope.generation)
    )
      throw new ProcessSandboxError(
        "scope_revoked",
        "旧 Task 授权版本不能启动命令。",
      );
    let entry = tasks.get(request.scope.taskId);
    if (!entry) {
      const connection = (async () => {
        const network =
          request.scope.sandboxMode !== "danger-full-access" &&
          options.resolveNetwork
            ? await options.resolveNetwork(request.scope)
            : options.network;
        // 内置运行时开关（设置 → 权限 → 内置运行时）：关闭时不给随包运行时的
        // bin 目录（PATH）与读根（授权），命令只能用宿主自带的运行时。
        const bundled = options.resolveBundledRuntimes
          ? await options.resolveBundledRuntimes(request.scope)
          : { allowed: true };
        const { runtimeReadRoots, runtimePathAdditions, ...connectionOptions } =
          options;
        return new TaskConnection(
          {
            ...connectionOptions,
            network,
            ...(bundled.allowed
              ? {
                  ...(runtimeReadRoots ? { runtimeReadRoots } : {}),
                  ...(runtimePathAdditions ? { runtimePathAdditions } : {}),
                }
              : {}),
            onSnapshot: (snapshot) => {
              restore.observe(snapshot);
              options.onSnapshot?.(snapshot);
            },
          },
          request,
        );
      })();
      const { taskId, generation } = request.scope;
      const created: TaskEntry = {
        connection,
        initialized: connection
          .then((helper) => helper.initialize(request))
          .catch(async (error: unknown) => {
            // 原命令报告失败。确认旧助手退出后，下一条命令才能重新建立连接。
            await closeHelper(created, "Task 进程沙箱初始化失败");
            if (tasks.get(taskId) === created) tasks.delete(taskId);
            throw error;
          }),
        generation,
        instanceId: request.scope.instanceId,
        projectId: request.scope.projectId,
        rootDirectory: request.scope.rootDirectory,
        phase: "ready",
        closeConfirmed: false,
        barrier: Promise.resolve(),
      };
      entry = created;
      minimumGenerations.set(taskId, generation);
      tasks.set(taskId, created);
      void created.initialized.catch((error: unknown) => {
        created.initializedError =
          error instanceof Error ? error : new Error(String(error));
        if (created.phase !== "closed") created.phase = "failed";
      });
    }
    if (
      entry.instanceId !== request.scope.instanceId ||
      entry.projectId !== request.scope.projectId ||
      entry.rootDirectory !== request.scope.rootDirectory
    )
      throw new ProcessSandboxError(
        "invalid_process_request",
        "Task 执行身份或主目录不可被调用方替换。",
      );
    if (entry.phase === "failed") {
      if (!entry.initializedError)
        throw new ProcessSandboxError(
          "stop_unconfirmed",
          "尚未确认上个命令已停止，请稍后重新选择权限。",
        );
      throw new ProcessSandboxError(
        "enforcement_unavailable",
        `命令沙箱初始化失败：${entry.initializedError.message}`,
        { cause: entry.initializedError },
      );
    }
    if (entry.phase !== "ready" || request.scope.generation < entry.generation)
      throw new ProcessSandboxError(
        "scope_revoked",
        "Task 执行授权已失效或正在撤销。",
      );
    return entry;
  };

  const closeHelper = async (entry: TaskEntry, reason: string) => {
    // 创建连接前失败时没有 helper。连接一旦建立，必须取得关闭回执并确认退出。
    const [connection] = await Promise.allSettled([entry.connection]);
    if (connection.status === "fulfilled") await connection.value.close(reason);
    entry.closeConfirmed = true;
  };

  const runBarrier = (
    entry: TaskEntry,
    operation: (connection: TaskConnection) => Promise<unknown>,
  ): Promise<void> => {
    if (entry.phase === "closed")
      return Promise.reject(
        new ProcessSandboxError("process_closed", "Task 已关闭。"),
      );
    entry.phase = "revoking";
    const apply = async () => {
      try {
        await entry.initialized;
      } catch (error) {
        // 授权切换与初始化失败并发时，已确认退出的助手没有待撤销资源。
        if (entry.closeConfirmed) return;
        throw error;
      }
      await operation(await entry.connection);
    };
    // 前一次的错误返回给原请求。后续显式变更按顺序核验当前的进程状态。
    const current = entry.barrier.then(apply, apply);
    entry.barrier = current;
    return current.then(
      () => {
        if (entry.barrier === current && entry.phase !== "closed")
          entry.phase = "ready";
      },
      (error: unknown) => {
        if (entry.barrier === current && entry.phase !== "closed")
          entry.phase = "failed";
        throw error;
      },
    );
  };

  const closeEntry = async (entry: TaskEntry, reason: string) => {
    if (entry.closeConfirmed) return;
    entry.phase = "closed";
    await entry.barrier.catch(() => {});
    await closeHelper(entry, reason);
  };

  const closeTask = async (
    taskId: string,
    reason: string,
    generation?: number,
  ): Promise<void> => {
    if (generation !== undefined) rejectStaleGeneration(taskId, generation);
    const entry = tasks.get(taskId);
    const floor = Math.max(
      closedTasks.get(taskId) ?? 0,
      minimumGenerations.get(taskId) ?? 0,
      entry?.generation ?? 0,
      generation ?? 0,
    );
    closedTasks.set(taskId, floor);
    minimumGenerations.set(taskId, floor);
    if (entry) await closeEntry(entry, reason);
  };

  const spawn = async (
    request: ProcessSpawnRequest,
    internalWriteRoots: readonly string[] = [],
    signal?: AbortSignal,
  ): Promise<ManagedTerminalProcess & ManagedStdioProcess> => {
    signal?.throwIfAborted();
    validateRequest(request);
    // 启动等待和取消必须引用同一份接纳输入，调用方后续编辑不能改变取消身份。
    request = structuredClone(request);
    if (request.runtimeReadRoots?.length) {
      const roots = await waitForSpawnAdmission(
        Promise.all(
          request.runtimeReadRoots.map(async (root) => {
            const canonical = await realpath(root);
            if (!(await stat(canonical)).isDirectory())
              throw new ProcessSandboxError(
                "invalid_process_request",
                "运行时读取根必须是已安装运行时的目录。",
              );
            return canonical;
          }),
        ),
        signal,
      );
      request = { ...request, runtimeReadRoots: [...new Set(roots)] };
    }
    // 只有 spawnCheckpoint 已验证并传入影子仓的私有目录。
    const admission = restore.reserve(
      request,
      internalWriteRoots.length > 0 ? "checkpoint" : "command",
    );
    let dispatched = false;
    let entry: TaskEntry;
    let connection: TaskConnection;
    let snapshot: ManagedProcessSnapshot;
    try {
      entry = ensureTask(request);
      await waitForSpawnAdmission(restore.admit(admission), signal);
      await waitForSpawnAdmission(entry.initialized, signal);
      if (entry.phase !== "ready")
        throw new ProcessSandboxError(
          "scope_revoked",
          "Task 正在撤销执行资源。",
        );
      connection = await waitForSpawnAdmission(entry.connection, signal);
      signal?.throwIfAborted();
      dispatched = true;
      snapshot = await spawnWithCancellation(
        connection,
        request,
        internalWriteRoots,
        signal,
        (receipt) => {
          if (receipt) {
            connection.snapshots.set(receipt.id, receipt);
            restore.observe(receipt);
          } else restore.discardUnlaunched(admission);
        },
      );
    } catch (error) {
      // IPC/启动结果不确定时保留写域；停止失败或helper失联绝不当作gone。
      if (
        !dispatched ||
        (error instanceof ProcessSandboxError &&
          error.code !== "stop_unconfirmed" &&
          error.code !== "spawn_failed")
      )
        restore.discardUnlaunched(admission);
      throw error;
    }
    const observed = connection.snapshots.get(snapshot.id);
    if (!observed?.finishedAt) connection.snapshots.set(snapshot.id, snapshot);
    restore.observe(observed ?? snapshot);
    const processId = snapshot.id;
    const child: ManagedTerminalProcess & ManagedStdioProcess = {
      id: processId,
      readOutput: async ({ offset, maxBytes, stream, preserveNul }) => {
        const output = (await connection.rpc({
          method: "output",
          processId,
          offset,
          maxBytes,
          ...(stream ? { stream } : {}),
          ...(preserveNul ? { preserveNul } : {}),
        })) as ProcessOutput;
        if (request.pty)
          await connection.outputConsumer(processId).consumeCaptured();
        return output;
      },
      onOutput: (listener) => {
        if (!request.pty)
          throw new ProcessSandboxError(
            "invalid_process_request",
            "该命令没有实时 PTY 输出。",
          );
        return connection.outputConsumer(processId).onOutput(listener);
      },
      onStdout: (listener) => {
        if (!request.stdio)
          throw new ProcessSandboxError(
            "invalid_process_request",
            "该命令没有完整 stdio stdout 流。",
          );
        return connection
          .outputConsumer(processId, "stdout")
          .onOutput(listener);
      },
      onStderr: (listener) => {
        if (!request.stdio)
          throw new ProcessSandboxError(
            "invalid_process_request",
            "该命令没有完整 stdio stderr 流。",
          );
        return connection
          .outputConsumer(processId, "stderr")
          .onOutput(listener);
      },
      writeStdin: async (data) => {
        if (entry.phase !== "ready")
          throw new ProcessSandboxError(
            "scope_revoked",
            "Task 正在撤销执行授权，命令不接受 stdin。",
          );
        await connection.rpc({ method: "stdin", processId, data });
      },
      resize: async (cols, rows) => {
        if (entry.phase !== "ready")
          throw new ProcessSandboxError(
            "scope_revoked",
            "Task 正在撤销执行授权，终端不接受 resize。",
          );
        await connection.rpc({ method: "resize", processId, cols, rows });
      },
      endStdin: async () => {
        await connection.rpc({ method: "endstdin", processId });
      },
      stop: async (reason) =>
        (connection.snapshots.get(processId)?.exit ??
          (await connection.rpc({
            method: "stop",
            processId,
            reason,
          }))) as ProcessExit,
      waitForExit: async () => {
        const exit = (connection.snapshots.get(processId)?.exit ??
          (await connection.rpc({ method: "wait", processId }))) as ProcessExit;
        if (request.pty) await connection.outputConsumer(processId).drain();
        if (request.stdio)
          await Promise.all([
            connection.outputConsumer(processId, "stdout").drain(),
            connection.outputConsumer(processId, "stderr").drain(),
          ]);
        return exit;
      },
      snapshot: () =>
        structuredClone(connection.snapshots.get(processId) ?? snapshot),
    };
    return child;
  };

  return {
    async openProjectReadLease(input, leaseOptions) {
      if (closed)
        throw new ProcessSandboxError("process_closed", "执行宿主已关闭。");
      const created = createProjectReadLease(input, {
        ...(leaseOptions?.signal ? { signal: leaseOptions.signal } : {}),
        validateRequest,
        createConnection: (initial) =>
          new TaskConnection<SandboxProcessSnapshot>(
            {
              ...options,
              network: { allowedDomains: [], deniedDomains: [] },
              onSnapshot: () => {},
            },
            initial,
          ),
        closed: () => projectLeases.delete(created.lease),
      });
      projectLeases.add(created.lease);
      try {
        await created.ready;
        return created.lease;
      } catch (error) {
        await created.lease.close("项目读取初始化失败");
        throw error;
      }
    },
    acquireRestoreBarrier: (scope, roots) => restore.acquire(scope, roots),
    // 只读请求必须先通过 helper 的同 scope OS 探针；缺失隔离能力时拒绝执行。
    readonlyExecution:
      !options.resolveNetwork && options.network.allowedDomains.length === 0,
    spawn: (request, spawnOptions) => spawn(request, [], spawnOptions?.signal),
    spawnPty: (request: ProcessPtySpawnRequest) => spawn(request),
    spawnStdio: (request, options) =>
      spawn({ ...request, stdio: "stream" }, [], options?.signal),
    async spawnCheckpoint(request) {
      if (!options.resolveInternalWriteRoots || !request.argv)
        throw new ProcessSandboxError(
          "invalid_process_request",
          "没有注册 checkpoint 私有目录执行 authority，或未使用精确 argv。",
        );
      const internalWriteRoots = await Promise.all(
        (
          await options.resolveInternalWriteRoots(request.scope, "checkpoint")
        ).map((root) => realpath(root)),
      );
      if (internalWriteRoots.length === 0)
        throw new ProcessSandboxError(
          "invalid_process_request",
          "checkpoint 私有目录未初始化。",
        );
      return spawn(request, internalWriteRoots);
    },
    async applyScopeChange(previous, next, reason) {
      if (
        previous.taskId !== next.taskId ||
        previous.instanceId !== next.instanceId ||
        previous.projectId !== next.projectId
      )
        throw new ProcessSandboxError(
          "invalid_process_request",
          "作用域更新不能改变 Task 的归属身份。",
        );
      rejectStaleGeneration(next.taskId, next.generation);
      minimumGenerations.set(
        next.taskId,
        Math.max(minimumGenerations.get(next.taskId) ?? 0, next.generation),
      );
      const entry = tasks.get(next.taskId);
      if (!entry) return;
      // 归档未完成后继续对话，先确认旧助手已关闭。新命令按本次权限建立连接。
      if (entry.phase === "closed") return closeEntry(entry, reason);
      entry.generation = Math.max(entry.generation, next.generation);
      await runBarrier(entry, (connection) =>
        connection.rpc({ method: "scopechange", next, reason }),
      );
    },
    async revokeTask(taskId, generation, reason) {
      rejectStaleGeneration(taskId, generation);
      minimumGenerations.set(
        taskId,
        Math.max(minimumGenerations.get(taskId) ?? generation, generation),
      );
      const entry = tasks.get(taskId);
      if (!entry) return;
      entry.generation = Math.max(entry.generation, generation);
      await runBarrier(entry, (connection) =>
        connection.rpc({ method: "revoke", generation, reason }),
      );
    },
    closeTask,
    async close(reason) {
      closed = true;
      const results = await Promise.allSettled([
        ...[...tasks.keys()].map((taskId) => closeTask(taskId, reason)),
        ...[...projectLeases].map((lease) => lease.close(reason)),
      ]);
      const failures = results.flatMap((result) =>
        result.status === "rejected" ? [result.reason] : [],
      );
      if (failures.length > 0)
        throw new AggregateError(failures, "部分 Task 的命令退出尚未确认。");
    },
  };
}
