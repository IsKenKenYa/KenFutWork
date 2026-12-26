import type { CodeExecutionScope } from "@kenfutwork/shared";

/**
 * 沙箱探测到的运行时事实（`ctx.capabilities` 的 `process-runtime` 贡献）。
 * 消费方（如 codemode）按绝对路径启动 Node，不自行猜 PATH，也不重复探测随包运行时。
 */
export const PROCESS_RUNTIME_CAPABILITY = "process-runtime";
export interface ProcessRuntimeFact {
  /** 实际用于启动进程 helper 的 Node 可执行文件绝对路径。 */
  nodePath: string;
}

export interface ProcessLimits {
  maxOutputBytes: number;
  previewMaxChars: number;
  yieldMs: number;
  killGraceMs: number;
}

/** 启动探针由宿主设置控制，不使用命令的终止宽限。 */
export interface NativeProcessLimits extends ProcessLimits {
  probeTimeoutMs: number;
}

export interface ProjectReadProcessScope {
  instanceId: string;
  projectId: string;
  connectionId: string;
  revision: string;
  rootDirectory: string;
  additionalDirectories: readonly string[];
}

export interface ProjectReadProcessLease {
  exec(input: {
    argv: { executable: string; args: readonly string[] };
    cwd?: string;
    input?: string;
    timeoutMs?: number | null;
    env?: Readonly<Record<string, string>>;
  }): Promise<{
    exit: ProcessExit;
    stdout: string;
    stderr: string;
    discardedBytes: number;
  }>;
  close(reason: string): Promise<void>;
}

/** helper 的 Project owner 与持久 Task 身份分开；revision 由 Project 行锁持有。 */
export interface ProjectReadSandboxScope {
  kind: "project-read";
  leaseId: string;
  instanceId: string;
  projectId: string;
  connectionId: string;
  revision: string;
  rootDirectory: string;
  additionalDirectories: readonly { path: string; access: "read-only" }[];
  sandboxMode: "read-only";
  /** 单个不可更新的 helper 生命周期版本，不代表 Task 或 Project 的授权修订。 */
  generation: 1;
  taskId?: never;
}

export type SandboxProcessScope = CodeExecutionScope | ProjectReadSandboxScope;
export type SandboxProcessRequest = Omit<ProcessSpawnRequest, "scope"> & {
  scope: SandboxProcessScope;
};
export type SandboxProcessSnapshot =
  | ManagedProcessSnapshot
  | (Omit<ManagedProcessSnapshot, "ownerTaskId"> & {
      ownerTaskId?: never;
      projectOwner: ProjectReadSandboxScope;
    });

export interface ProcessEnforcement {
  backend:
    | "srt-seatbelt"
    | "srt-bwrap"
    | "windows-task-broker"
    | "host-account";
  filesystem: "enforced" | "unrestricted";
  network?: "unrestricted";
  processRange: "pid-namespace" | "process-group" | "job-object";
  permissionsGeneration: number;
}

export interface ProcessSpawnRequest {
  scope: CodeExecutionScope;
  /** 仅真实 PTY；不会以 pipes 降级。 */
  pty?: { cols: number; rows: number };
  /** 精确 argv 的完整双向协议 pipes；不使用 PTY。 */
  stdio?: "stream";
  agentId: string;
  invocationId: string;
  command?: string;
  argv?: { executable: string; args: readonly string[] };
  cwd?: string;
  shell?: string;
  background: boolean;
  timeoutMs?: number | null;
  limits: ProcessLimits;
  /** 用户显式执行环境；不从服务端 process.env 批量继承。 */
  env?: Readonly<Record<string, string>>;
  /** 仅可信执行 Provider 签发的本次运行时目录；不是模型参数，不增加 Task 文件写权限。 */
  runtimeReadRoots?: readonly string[];
  /** 仅可信本机 CLI 驱动签发的登录配置目录白名单（允许读取与令牌刷新写入）。 */
  runtimeWriteRoots?: readonly string[];
  /** 仅可信驱动签发的额外允许域名（目标模型 API 与 127.0.0.1 回环工具桥）。 */
  extraAllowedDomains?: readonly string[];
}

export type ProcessPtySpawnRequest = Omit<
  ProcessSpawnRequest,
  "command" | "shell" | "argv" | "pty" | "stdio"
> & {
  argv: { executable: string; args: readonly string[] };
  pty: { cols: number; rows: number };
};

export type ProcessStdioSpawnRequest = Omit<
  ProcessSpawnRequest,
  "command" | "shell" | "argv" | "pty" | "stdio"
> & {
  argv: { executable: string; args: readonly string[] };
};

export type ManagedProcessState =
  | "starting"
  | "running"
  | "exited"
  | "stopped"
  | "failed";

export interface ProcessExit {
  exitCode: number | null;
  signal: string | null;
  reason: string | null;
  stopped: boolean;
  rangeEmpty: boolean;
}

export type ProcessOutputStream = "stdout" | "stderr";

export interface ProcessOutput {
  data: string;
  offset: number;
  nextOffset: number;
  retainedBytes: number;
  totalBytes: number;
  discardedBytes: number;
  truncated: boolean;
  done: boolean;
}

export interface ManagedProcessSnapshot {
  id: string;
  ownerTaskId: string;
  agentId: string;
  invocationId: string;
  generation: number;
  state: ManagedProcessState;
  pid: number | null;
  startedAt: string;
  finishedAt: string | null;
  enforcement: ProcessEnforcement | null;
  exit: ProcessExit | null;
  retainedBytes: number;
  totalBytes: number;
  discardedBytes: number;
  /** 私有日志文件引用；消费方仍须按 ownerTaskId 鉴权。 */
  outputPath: string;
}

export interface ManagedProcess {
  readonly id: string;
  readOutput(input: {
    offset: number;
    maxBytes: number;
    stream?: ProcessOutputStream;
    /** 保留 NUL 分隔字节（影子 Git 的 `-z` 清单等）；默认剥掉以免进 jsonb。 */
    preserveNul?: boolean;
  }): Promise<ProcessOutput>;
  writeStdin(data: string): Promise<void>;
  endStdin(): Promise<void>;
  stop(reason: string): Promise<ProcessExit>;
  waitForExit(): Promise<ProcessExit>;
  snapshot(): ManagedProcessSnapshot;
}

export interface TerminalOutputCursor {
  sequence: number;
  /** 全量送达 UTF8 字节游标，与 retained capture 的截断独立。 */
  offset: number;
  nextOffset: number;
}
export type TerminalOutputListener = (
  data: string,
  cursor: TerminalOutputCursor,
) => void | Promise<void>;

export interface ManagedTerminalProcess extends ManagedProcess {
  /** 原始 PTY 流；Promise 完成才 ACK，与有界历史 capture 独立。 */
  onOutput(listener: TerminalOutputListener): () => void;
  resize(cols: number, rows: number): Promise<void>;
}

export interface ManagedStdioProcess extends ManagedProcess {
  onStdout(listener: TerminalOutputListener): () => void;
  onStderr(listener: TerminalOutputListener): () => void;
}

export interface ProcessSandbox {
  openProjectReadLease(
    input: { scope: ProjectReadProcessScope; limits: ProcessLimits },
    options?: { signal?: AbortSignal },
  ): Promise<ProjectReadProcessLease>;
  /** 仅受验证执行路径可声明：read-only 请求先通过同 scope OS 只读探针且无网，否则拒绝启动。 */
  readonly readonlyExecution?: boolean;
  acquireRestoreBarrier(
    scope: CodeExecutionScope,
    roots: readonly string[],
  ): Promise<{ release(): void | Promise<void> }>;
  /** 普通命令；`signal` 只取消启动等待，句柄返回后的运行取消由消费方调用 stop 并确认退出（与 spawnStdio 同一口径）。 */
  spawn(
    request: ProcessSpawnRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ManagedProcess>;
  spawnPty(request: ProcessPtySpawnRequest): Promise<ManagedTerminalProcess>;
  /** signal 取消启动等待；返回句柄后的运行取消由消费方调用 stop 并确认退出。 */
  spawnStdio(
    request: ProcessStdioSpawnRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ManagedStdioProcess>;
  /** 仅系统 checkpoint consumer 使用；私有根由 Profile 解析，模型输入不能签发。 */
  spawnCheckpoint(request: ProcessSpawnRequest): Promise<ManagedProcess>;
  applyScopeChange(
    previous: CodeExecutionScope,
    next: CodeExecutionScope,
    reason: string,
  ): Promise<void>;
  /** 新 generation 是收紧后的版本；屏障完成之前所有新命令/stdin 均拒绝。 */
  revokeTask(taskId: string, generation: number, reason: string): Promise<void>;
  closeTask(taskId: string, reason: string, generation?: number): Promise<void>;
  close(reason: string): Promise<void>;
}

export interface ProcessSandboxOptions {
  captureRoot: string;
  resolveProbeTimeoutMs?: (instanceId: string) => Promise<number>;
  nodePath?: string;
  helperPath?: string;
  helperExecArgv?: string[];
  windowsBrokerPath?: string;
  network: {
    allowedDomains: readonly string[];
    deniedDomains: readonly string[];
  };
  /** Workspace 设置在每 Task helper 启动时解析，不轮换宿主进程 SRT 单例。 */
  resolveNetwork?: (scope: CodeExecutionScope) => Promise<{
    allowedDomains: readonly string[];
    deniedDomains: readonly string[];
  }>;
  resolveInternalWriteRoots?: (
    scope: CodeExecutionScope,
    purpose: "checkpoint",
  ) => Promise<readonly string[]>;
  /** 宿主运行时只读目录（Node/动态库/系统命令），由 profile 按实际安装路径供给。 */
  runtimeReadRoots?: readonly string[];
  /**
   * 随包运行时的 bin 目录（前置进沙箱 PATH）。与 `runtimeReadRoots` 成对：
   * PATH 决定「找得到」，readRoots 决定「跑得起来」——只给后者时 `python` 按名字找不到。
   */
  runtimePathAdditions?: readonly string[];
  /**
   * 运行期过滤随包运行时（设置 → 权限 → 内置运行时）。
   *
   * 返回 `allowed: false` 时，这次 Task 的沙箱**不前置随包运行的 bin 目录、也不授权它们的读根**，
   * 命令只能用宿主自带的运行时（或都没有）。缺省视为允许，与改造前一致。
   * 每次建立 Task 连接时调用一次：设置是运行期可改的，新命令要按新设置走。
   */
  resolveBundledRuntimes?: (
    scope: CodeExecutionScope,
  ) => Promise<{ allowed: boolean }>;
  onSnapshot?: (snapshot: ManagedProcessSnapshot) => void;
}

export class ProcessSandboxError extends Error {
  constructor(
    readonly code:
      | "restore_conflict"
      | "scope_revoked"
      | "enforcement_unavailable"
      | "spawn_failed"
      | "process_closed"
      | "stop_unconfirmed"
      | "invalid_process_request"
      | "output_failed",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProcessSandboxError";
  }
}
