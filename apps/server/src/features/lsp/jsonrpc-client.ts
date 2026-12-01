import { Buffer } from "node:buffer";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import {
  languageServerSpawnSpec,
  windowsProcessTreeKillArgs,
} from "./providers.js";
import { LspError } from "./types.js";

/**
 * 轻量 stdio JSON-RPC 2.0 客户端，按 LSP base protocol（`Content-Length`
 * 字节分帧）通信：
 * - 严格按字节解析长度（UTF-8 多字节文本不能按字符数计算），支持一条
 *   数据块携带多条消息、也支持一条消息跨多个数据块；
 * - 并发请求按 id 匹配，每个请求有独立等待上限，超时或取消只拒绝该请求；
 * - 缓存 `textDocument/publishDiagnostics` 推送，供诊断查询等待新结果；
 * - 子进程退出或 spawn 失败时立即拒绝全部在途请求，不再挂起调用方；
 * - 关闭时先 `shutdown` + `exit`，超时后按进程组发送终止信号回收
 *   语言服务器派生的 helper，避免残留进程。
 */

const HEADER_SEPARATOR = "\r\n\r\n";
/** 头部上限；服务器始终不发分隔符时不能无限增长缓冲。 */
const MAX_HEADER_BYTES = 1 << 16;
/** 单条消息体上限；超出视为协议错误并关闭连接。 */
const DEFAULT_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** 保留的 stderr 尾部上限，只用于错误提示。 */
const DEFAULT_MAX_STDERR_BYTES = 1024 * 1024;
/** 关闭时等待服务器自行退出的上限；超时后升级到信号终止。 */
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 2_000;
/** SIGTERM 到 SIGKILL 的宽限，同时限制关闭后等待进程退出的时间。 */
const DEFAULT_KILL_GRACE_MS = 2_000;
/** 诊断缓存按 URI 保留的上限；长期会话里未再打开的文档不会无限累积。 */
const DIAGNOSTICS_CACHE_MAX_URIS = 200;

/** 把一条 JSON-RPC 消息编码成 `Content-Length` 分帧的字节。 */
export function encodeMessage(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

/**
 * 流式解码器：喂入 stdout 字节块，返回已经完整的 JSON 消息体。
 * 只解析 `Content-Length`，忽略其他头部（与 LSP base protocol 一致）。
 */
export class LspMessageDecoder {
  private buffer: Buffer = Buffer.alloc(0);
  private readonly maxMessageBytes: number;

  constructor(maxMessageBytes = DEFAULT_MAX_MESSAGE_BYTES) {
    this.maxMessageBytes = maxMessageBytes;
  }

  push(chunk: Buffer): unknown[] {
    this.buffer =
      this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const messages: unknown[] = [];
    for (;;) {
      const next = this.readOne();
      if (!next.ready) return messages;
      messages.push(next.message);
    }
  }

  private readOne(): { ready: false } | { ready: true; message: unknown } {
    const separator = this.buffer.indexOf(HEADER_SEPARATOR);
    if (separator < 0) {
      if (this.buffer.length > MAX_HEADER_BYTES)
        throw new LspError(
          "protocol_error",
          `语言服务器消息头超过 ${MAX_HEADER_BYTES} 字节仍未结束。`,
        );
      return { ready: false };
    }
    if (separator > MAX_HEADER_BYTES)
      throw new LspError(
        "protocol_error",
        `语言服务器消息头超过 ${MAX_HEADER_BYTES} 字节。`,
      );
    const header = this.buffer.toString("ascii", 0, separator);
    const contentLength = parseContentLength(header);
    if (contentLength > this.maxMessageBytes)
      throw new LspError(
        "protocol_error",
        `语言服务器消息长度 ${contentLength} 字节超过 ${this.maxMessageBytes} 字节上限。`,
      );
    const bodyStart = separator + HEADER_SEPARATOR.length;
    const bodyEnd = bodyStart + contentLength;
    if (this.buffer.length < bodyEnd) return { ready: false };
    const body = this.buffer.toString("utf8", bodyStart, bodyEnd);
    this.buffer = this.buffer.subarray(bodyEnd);
    try {
      return { ready: true, message: JSON.parse(body) };
    } catch (error) {
      throw new LspError(
        "protocol_error",
        `语言服务器返回的消息不是有效 JSON：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}

function parseContentLength(header: string): number {
  for (const line of header.split("\r\n")) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    if (line.slice(0, colon).trim().toLowerCase() !== "content-length")
      continue;
    const value = line.slice(colon + 1).trim();
    if (!/^\d+$/.test(value))
      throw new LspError(
        "protocol_error",
        `语言服务器消息头里的 Content-Length 无效：${JSON.stringify(line)}`,
      );
    return Number(value);
  }
  throw new LspError("protocol_error", "语言服务器消息头缺少 Content-Length。");
}

export interface JsonRpcClientOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  /** 单次请求默认等待上限（毫秒）。 */
  requestTimeoutMs: number;
  maxMessageBytes?: number;
  maxStderrBytes?: number;
  shutdownTimeoutMs?: number;
  killGraceMs?: number;
}

export interface JsonRpcRequestOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** 一条服务端诊断推送（原始 wire 形状由服务层规范化）。 */
export interface DiagnosticsPush {
  uri: string;
  diagnostics: readonly unknown[];
  /** 每次推送递增；用于判断本次同步后是否收到新结果。 */
  revision: number;
}

interface PendingRequest {
  method: string;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  abort?: (() => void) | undefined;
}

interface DiagnosticsWaiter {
  uri: string;
  afterRevision: number;
  resolve: (push: DiagnosticsPush | null) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  abort?: (() => void) | undefined;
}

/** 服务端发给客户端的请求：只应答基础生命周期与配置读取，其余明确拒绝。 */
const LIFECYCLE_NOOP_METHODS = new Set([
  "window/workDoneProgress/create",
  "client/registerCapability",
  "client/unregisterCapability",
]);

export class JsonRpcClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly decoder: LspMessageDecoder;
  private readonly pending = new Map<number, PendingRequest>();
  private readonly diagnosticsByUri = new Map<string, DiagnosticsPush>();
  private readonly diagnosticsWaiters = new Set<DiagnosticsWaiter>();
  private readonly maxStderrBytes: number;
  private readonly shutdownTimeoutMs: number;
  private readonly killGraceMs: number;
  private nextId = 1;
  private diagnosticsSequence = 0;
  private stderrTail = "";
  private finished = false;
  private closeRequested = false;
  private failure: LspError | undefined;
  private shutdownPromise: Promise<void> | undefined;
  private resolveSettled!: () => void;
  private readonly settled: Promise<void> = new Promise<void>((resolve) => {
    this.resolveSettled = resolve;
  });

  constructor(private readonly options: JsonRpcClientOptions) {
    this.decoder = new LspMessageDecoder(options.maxMessageBytes);
    this.maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;
    this.shutdownTimeoutMs =
      options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    this.killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;
    const launch = languageServerSpawnSpec(options.command, options.args);
    this.child = spawn(launch.command, launch.args, {
      cwd: options.cwd,
      env: { ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsVerbatimArguments: launch.windowsVerbatimArguments,
      // 独立进程组：关闭时按组回收 language server 派生的 helper 进程，
      // 只结束直接子进程会留下仍在监听的残余进程。
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    this.child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => this.onStderr(chunk));
    this.child.stdin.on("error", (error) => {
      this.fail(
        new LspError("transport", `无法写入语言服务器：${error.message}`),
      );
    });
    this.child.once("error", (error) => {
      this.fail(
        new LspError("spawn_failed", `无法启动语言服务器：${error.message}`),
      );
    });
    this.child.once("exit", (code, signal) => {
      this.fail(this.exitFailure(code, signal));
      // 领导者退出后组内 helper 可能仍在运行；事件处理器不能抛错中断服务，
      // close() 会再次清理并把失败报告给调用方。
      try {
        this.killRemainingGroup();
      } catch {
        // 清理失败由 close() 的同一操作负责报告。
      }
    });
  }

  /** 子进程已经退出或传输已经失败；后续请求立即拒绝。 */
  get dead(): boolean {
    return this.finished;
  }

  /** 保留的 stderr 尾部上限，只用于错误提示。 */
  /** 发送请求并等待结果；超时、取消、退出都会拒绝该请求。 */
  request(
    method: string,
    params: unknown,
    options: JsonRpcRequestOptions = {},
  ): Promise<unknown> {
    if (this.closeRequested)
      return Promise.reject(
        new LspError("closed", "语言服务器正在关闭，不能发起新请求。"),
      );
    return this.sendRequest(method, params, options, false);
  }

  /** 发送通知；不等待结果。 */
  notify(method: string, params: unknown): Promise<void> {
    if (this.closeRequested)
      return Promise.reject(
        new LspError("closed", "语言服务器正在关闭，不能发送通知。"),
      );
    return this.write({ jsonrpc: "2.0", method, params });
  }

  /** 最近一次诊断推送。 */
  latestDiagnostics(uri: string): DiagnosticsPush | undefined {
    return this.diagnosticsByUri.get(uri);
  }

  /** 该文档已收到的诊断推送序号；0 表示还没收到过。 */
  diagnosticsRevision(uri: string): number {
    return this.diagnosticsByUri.get(uri)?.revision ?? 0;
  }

  /**
   * 等待指定文档序号大于 `afterRevision` 的新推送；
   * 等待窗口内没有新推送时返回 null，由服务层标记结果可能过期。
   */
  waitForDiagnostics(
    uri: string,
    afterRevision: number,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<DiagnosticsPush | null> {
    const latest = this.diagnosticsByUri.get(uri);
    if (latest && latest.revision > afterRevision)
      return Promise.resolve(latest);
    if (this.finished)
      return Promise.reject(
        this.failure ?? new LspError("closed", "语言服务器已退出。"),
      );
    if (signal?.aborted) return Promise.reject(abortReason(signal));
    return new Promise((resolve, reject) => {
      const waiter: DiagnosticsWaiter = {
        uri,
        afterRevision,
        resolve,
        reject,
        timer: setTimeout(() => {
          this.removeWaiter(waiter);
          resolve(null);
        }, timeoutMs),
        abort: undefined,
      };
      waiter.timer.unref();
      if (signal) {
        const onAbort = () => {
          this.removeWaiter(waiter);
          reject(abortReason(signal));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        waiter.abort = () => signal.removeEventListener("abort", onAbort);
      }
      this.diagnosticsWaiters.add(waiter);
    });
  }

  /** 关闭连接：先尝试协议内关闭，超时后按进程组终止。可重复调用。 */
  close(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.closeRequested = true;
    this.shutdownPromise = this.shutdown();
    return this.shutdownPromise;
  }

  private async shutdown(): Promise<void> {
    if (this.finished) {
      await this.settled;
      this.killRemainingGroup();
      return;
    }
    try {
      await this.sendRequest(
        "shutdown",
        null,
        {
          timeoutMs: this.shutdownTimeoutMs,
        },
        true,
      );
    } catch {
      // 服务器可能已经退出或拒绝关闭请求；后面的信号升级负责回收。
    }
    this.sendExit();
    if (await this.waitForSettled(this.shutdownTimeoutMs)) return;
    this.signalProcess("SIGTERM");
    if (await this.waitForSettled(this.killGraceMs)) return;
    this.signalProcess("SIGKILL");
    if (!(await this.waitForSettled(this.killGraceMs)))
      throw new LspError(
        "transport",
        "语言服务器在关闭后仍未退出，进程可能仍在运行。",
      );
  }

  /**
   * 发送 exit 通知后立即结束 stdin：不等待 drain 回调，语言服务器停止读
   * stdin 时 close() 也能进入有界的等待退出与信号升级分支。
   */
  private sendExit(): void {
    if (this.finished) return;
    try {
      this.child.stdin.write(
        encodeMessage({ jsonrpc: "2.0", method: "exit", params: null }),
      );
    } catch {
      // 管道已断开时写入失败；后面的等待退出与信号升级负责回收。
    }
    try {
      this.child.stdin.end();
    } catch {
      // 同上：结束失败的流已经不可写，进程回收仍继续。
    }
  }

  private async waitForSettled(timeoutMs: number): Promise<boolean> {
    if (this.finished) return true;
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref();
      void this.settled.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /**
   * 按进程组发送信号；组内 helper 一并回收。Windows 没有进程组信号，改用
   * `taskkill /pid <pid> /T /F` 终止整棵进程树；`ESRCH` 表示目标已经退出，
   * 其他错误退回直接子进程信号，不掩盖真实失败。
   */
  private signalProcess(signal: NodeJS.Signals): void {
    const pid = this.child.pid;
    if (pid === undefined || this.finished) return;
    if (process.platform === "win32") {
      this.killWindowsProcessTree(pid);
      return;
    }
    try {
      process.kill(-pid, signal);
    } catch (error) {
      if (isNoSuchProcess(error)) return;
      this.child.kill(signal);
    }
  }

  /** Windows 终止子进程树；taskkill 不可用时退回结束直接子进程。 */
  private killWindowsProcessTree(pid: number): void {
    try {
      const killer = spawn("taskkill", windowsProcessTreeKillArgs(pid), {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => this.child.kill());
      killer.once("exit", (code) => {
        if (code !== 0) this.child.kill();
      });
    } catch {
      this.child.kill();
    }
  }

  /** 领导者已经退出时，清空同组残留 helper；没有残留时 ESRCH 是正常结果。 */
  private killRemainingGroup(): void {
    const pid = this.child.pid;
    if (pid === undefined || process.platform === "win32") return;
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      if (!isNoSuchProcess(error)) throw error;
    }
  }

  private sendRequest(
    method: string,
    params: unknown,
    options: JsonRpcRequestOptions,
    allowDuringClose: boolean,
  ): Promise<unknown> {
    if (this.finished)
      return Promise.reject(
        this.failure ?? new LspError("closed", "语言服务器已退出。"),
      );
    if (this.closeRequested && !allowDuringClose)
      return Promise.reject(
        new LspError("closed", "语言服务器正在关闭，不能发起新请求。"),
      );
    const id = this.nextId++;
    const timeoutMs = options.timeoutMs ?? this.options.requestTimeoutMs;
    return new Promise<unknown>((resolve, reject) => {
      const pending: PendingRequest = {
        method,
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.pending.get(id) !== pending) return;
          this.pending.delete(id);
          pending.abort?.();
          pending.reject(
            new LspError(
              "request_timeout",
              `语言服务器在 ${timeoutMs} 毫秒内没有响应 ${method}。`,
            ),
          );
          // 只取消这一条请求，连接仍可服务后续查询。
          void this.write({
            jsonrpc: "2.0",
            method: "$/cancelRequest",
            params: { id },
          }).catch(() => undefined);
        }, timeoutMs),
        abort: undefined,
      };
      pending.timer.unref();
      this.pending.set(id, pending);
      if (options.signal) {
        const signal = options.signal;
        const onAbort = () => {
          if (this.pending.get(id) !== pending) return;
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.abort?.();
          pending.reject(abortReason(signal));
          void this.write({
            jsonrpc: "2.0",
            method: "$/cancelRequest",
            params: { id },
          }).catch(() => undefined);
        };
        signal.addEventListener("abort", onAbort, { once: true });
        pending.abort = () => signal.removeEventListener("abort", onAbort);
      }
      void this.write({ jsonrpc: "2.0", id, method, params }).catch(
        (error: unknown) => {
          if (this.pending.get(id) !== pending) return;
          this.pending.delete(id);
          pending.reject(
            error instanceof Error
              ? error
              : new LspError("transport", String(error)),
          );
        },
      );
    });
  }

  private write(message: unknown): Promise<void> {
    if (this.finished)
      return Promise.reject(
        this.failure ?? new LspError("closed", "语言服务器已退出。"),
      );
    return new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => {
        this.fail(
          new LspError("transport", `无法写入语言服务器：${error.message}`),
        );
        reject(error);
      };
      try {
        this.child.stdin.write(encodeMessage(message), (error) => {
          if (error) fail(error);
          else resolve();
        });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onStdout(chunk: Buffer): void {
    let messages: unknown[];
    try {
      messages = this.decoder.push(chunk);
    } catch (error) {
      // 分帧错误意味着字节流位置已不可信，必须关闭连接，不能继续猜测。
      // 先按进程组终止，再记录失败，避免 helper 继续持有管道。
      this.signalProcess("SIGKILL");
      this.fail(
        error instanceof LspError
          ? error
          : new LspError("protocol_error", String(error)),
      );
      return;
    }
    for (const message of messages) this.dispatch(message);
  }

  private dispatch(message: unknown): void {
    if (message === null || typeof message !== "object") {
      this.fail(new LspError("protocol_error", "语言服务器返回了非对象消息。"));
      return;
    }
    const frame = message as Record<string, unknown>;
    const method = frame.method;
    const id = frame.id;
    if (
      typeof method === "string" &&
      (typeof id === "number" || typeof id === "string")
    ) {
      void this.answerServerRequest(id, method, frame.params);
      return;
    }
    if (typeof method === "string") {
      this.handleNotification(method, frame.params);
      return;
    }
    if (typeof id === "number") {
      this.handleResponse(id, frame);
      return;
    }
    this.fail(
      new LspError(
        "protocol_error",
        "语言服务器返回了无法识别的 JSON-RPC 消息。",
      ),
    );
  }

  private handleNotification(method: string, params: unknown): void {
    if (method === "textDocument/publishDiagnostics") {
      const record =
        params && typeof params === "object"
          ? (params as Record<string, unknown>)
          : undefined;
      if (
        record &&
        typeof record.uri === "string" &&
        Array.isArray(record.diagnostics)
      ) {
        const push: DiagnosticsPush = {
          uri: record.uri,
          diagnostics: record.diagnostics,
          revision: ++this.diagnosticsSequence,
        };
        // 局部内部缓存护栏：按 URI 最多保留固定条目，最近推送的留在末尾，
        // 超出时从最旧插入的条目开始淘汰，长会话不会无限累积。
        this.diagnosticsByUri.delete(record.uri);
        this.diagnosticsByUri.set(record.uri, push);
        while (this.diagnosticsByUri.size > DIAGNOSTICS_CACHE_MAX_URIS) {
          const oldestUri = this.diagnosticsByUri.keys().next().value;
          if (oldestUri === undefined) break;
          this.diagnosticsByUri.delete(oldestUri);
        }
        for (const waiter of this.diagnosticsWaiters) {
          if (waiter.uri === push.uri && push.revision > waiter.afterRevision) {
            this.removeWaiter(waiter);
            waiter.resolve(push);
          }
        }
      }
    }
  }

  private handleResponse(id: number, frame: Record<string, unknown>): void {
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.abort?.();
    const error = frame.error;
    if (error !== null && typeof error === "object") {
      const record = error as Record<string, unknown>;
      const code = typeof record.code === "number" ? ` ${record.code}` : "";
      const message =
        typeof record.message === "string" ? record.message : "没有错误说明";
      pending.reject(
        new LspError(
          "server_error",
          `语言服务器拒绝 ${pending.method}（JSON-RPC 错误${code}）：${message}`,
        ),
      );
      return;
    }
    pending.resolve(frame.result);
  }

  private async answerServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      let response: Record<string, unknown>;
      if (method === "workspace/configuration") {
        const record =
          params && typeof params === "object"
            ? (params as Record<string, unknown>)
            : undefined;
        const items = Array.isArray(record?.items) ? record.items : [];
        response = { result: items.map(() => null) };
      } else if (LIFECYCLE_NOOP_METHODS.has(method)) {
        response = { result: null };
      } else {
        response = {
          error: {
            code: -32601,
            message: `本客户端不支持语言服务器请求 ${method}。`,
          },
        };
      }
      await this.write({ jsonrpc: "2.0", id, ...response });
    } catch {
      // 连接已经失败时服务端请求也无法应答；失败原因已记录在连接状态。
    }
  }

  private onStderr(chunk: Buffer): void {
    this.stderrTail = `${this.stderrTail}${chunk.toString("utf8")}`;
    if (this.stderrTail.length > this.maxStderrBytes)
      this.stderrTail = this.stderrTail.slice(-this.maxStderrBytes);
  }

  private exitFailure(
    code: number | null,
    signal: NodeJS.Signals | null,
  ): LspError {
    const tail = this.stderrTail.trim();
    const detail = tail ? `；stderr: ${tail}` : "";
    return new LspError(
      "server_exited",
      `语言服务器进程已退出（退出码 ${
        code === null ? "无" : code
      }${signal ? `，信号 ${signal}` : ""}）${detail}`,
    );
  }

  /** 记录首个失败原因并拒绝全部在途请求与诊断等待。 */
  private fail(error: LspError): void {
    if (this.finished) return;
    this.finished = true;
    this.failure = error;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.abort?.();
      pending.reject(error);
    }
    this.pending.clear();
    for (const waiter of this.diagnosticsWaiters) {
      clearTimeout(waiter.timer);
      waiter.abort?.();
      waiter.reject(error);
    }
    this.diagnosticsWaiters.clear();
    this.child.stdin.destroy();
    this.resolveSettled();
  }

  private removeWaiter(waiter: DiagnosticsWaiter): void {
    this.diagnosticsWaiters.delete(waiter);
    clearTimeout(waiter.timer);
    waiter.abort?.();
  }
}

function isNoSuchProcess(error: unknown): boolean {
  return (
    error !== null &&
    typeof error === "object" &&
    "code" in error &&
    error.code === "ESRCH"
  );
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new LspError("closed", "代码智能查询已取消。");
}
