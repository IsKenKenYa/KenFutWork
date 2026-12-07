import { createConnection, type Socket } from "node:net";
import { AGENT_GOVERNANCE_DEFAULTS } from "@kenfutwork/shared";

export type CuaDriverErrorCode =
  | "unavailable"
  | "disconnected"
  | "timeout"
  | "aborted"
  | "protocol"
  | "daemon_error";

export class CuaDriverClientError extends Error {
  readonly code: CuaDriverErrorCode;
  readonly exitCode?: number;

  constructor(
    code: CuaDriverErrorCode,
    message: string,
    options?: { exitCode?: number; cause?: unknown },
  ) {
    super(
      message,
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "CuaDriverClientError";
    this.code = code;
    if (options?.exitCode !== undefined) {
      this.exitCode = options.exitCode;
    }
  }
}

export interface CuaDriverMetadata {
  capability_version?: string;
  contract_version?: string;
  driver_version?: string;
  embedded?: boolean;
  host_bundle_id?: string | null;
  mcp_protocol_version?: string;
  permissions_pending?: boolean;
  pid?: number;
  tools_list_schema_version?: string;
}

export type CuaDriverContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; data: string }
  | { type: string; [key: string]: unknown };

export interface CuaRawToolResult {
  content?: CuaDriverContentBlock[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface CuaDaemonPermissionPromptResult {
  prompted: boolean;
  embedded?: boolean;
  permission?: string | null;
  accessibility: boolean;
  screen_recording: boolean;
  source?: Record<string, unknown>;
}

interface DaemonWireResponse {
  ok: boolean;
  result?: unknown;
  error?: string;
  exit_code?: number;
}

export function sendCuaDaemonRequest<T = unknown>(
  endpoint: string,
  payload: Record<string, unknown>,
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<T> {
  const timeoutMs =
    options?.timeoutMs ?? AGENT_GOVERNANCE_DEFAULTS.computerUseActionTimeoutMs;
  const signal = options?.signal;
  if (signal?.aborted) {
    return Promise.reject(
      new CuaDriverClientError("aborted", "cua-driver 调用已取消。", {
        cause: signal.reason,
      }),
    );
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let buffer = "";
    let socket: Socket | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener("abort", onAbort);
      socket?.removeAllListeners();
      socket?.destroy();
      socket = null;
    };

    const fail = (error: CuaDriverClientError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const succeed = (value: T) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };

    const onAbort = () => {
      fail(
        new CuaDriverClientError("aborted", "cua-driver 调用已取消。", {
          cause: signal?.reason,
        }),
      );
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      fail(
        new CuaDriverClientError(
          "timeout",
          `cua-driver 请求超时（${timeoutMs}ms）`,
        ),
      );
    }, timeoutMs);

    try {
      socket = createConnection(endpoint);
    } catch (error) {
      fail(
        new CuaDriverClientError(
          "unavailable",
          `无法连接 cua-driver：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
      );
      return;
    }

    socket.setNoDelay(true);
    socket.setEncoding("utf8");

    socket.once("connect", () => {
      if (settled || !socket) return;
      socket.write(`${JSON.stringify(payload)}\n`);
    });

    socket.on("data", (chunk: string) => {
      if (settled) return;
      buffer += chunk;
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) return;
      const line = buffer.slice(0, newlineIndex).trim();
      let parsed: DaemonWireResponse;
      try {
        parsed = JSON.parse(line) as DaemonWireResponse;
      } catch (error) {
        fail(
          new CuaDriverClientError(
            "protocol",
            `cua-driver 返回无效 JSON：${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          ),
        );
        return;
      }
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.ok !== "boolean"
      ) {
        fail(new CuaDriverClientError("protocol", "cua-driver 响应格式异常。"));
        return;
      }
      if (!parsed.ok) {
        fail(
          new CuaDriverClientError(
            "daemon_error",
            parsed.error ?? "cua-driver 返回错误",
            parsed.exit_code !== undefined
              ? { exitCode: parsed.exit_code }
              : undefined,
          ),
        );
        return;
      }
      succeed(parsed.result as T);
    });

    socket.once("error", (error: NodeJS.ErrnoException) => {
      const unavailable =
        error.code === "ENOENT" ||
        error.code === "ECONNREFUSED" ||
        error.code === "ENOTSOCK";
      fail(
        new CuaDriverClientError(
          unavailable ? "unavailable" : "disconnected",
          `cua-driver 连接错误：${error.message}`,
          { cause: error },
        ),
      );
    });

    socket.once("close", (hadError) => {
      if (settled || hadError) return;
      fail(
        new CuaDriverClientError(
          "disconnected",
          "cua-driver 在返回完整响应前断开连接。",
        ),
      );
    });
  });
}

export class CuaDriverClient {
  constructor(private readonly endpoint: string) {}

  metadata(options?: { timeoutMs?: number; signal?: AbortSignal }) {
    return sendCuaDaemonRequest<CuaDriverMetadata>(
      this.endpoint,
      { method: "metadata" },
      options,
    );
  }

  listTools(options?: { timeoutMs?: number; signal?: AbortSignal }) {
    return sendCuaDaemonRequest<unknown>(
      this.endpoint,
      { method: "list" },
      options,
    );
  }

  call(
    name: string,
    args: Record<string, unknown> = {},
    options?: {
      sessionId?: string | undefined;
      timeoutMs?: number | undefined;
      signal?: AbortSignal | undefined;
    },
  ) {
    return sendCuaDaemonRequest<CuaRawToolResult>(
      this.endpoint,
      {
        method: "call",
        name,
        args,
        ...(options?.sessionId ? { session_id: options.sessionId } : {}),
        client_kind: "typescript_sdk",
      },
      {
        ...(options?.timeoutMs !== undefined
          ? { timeoutMs: options.timeoutMs }
          : {}),
        ...(options?.signal !== undefined ? { signal: options.signal } : {}),
      },
    );
  }

  shutdown(options?: { timeoutMs?: number }) {
    return sendCuaDaemonRequest<unknown>(
      this.endpoint,
      { method: "shutdown" },
      options?.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : undefined,
    );
  }

  requestPermissions(options?: {
    permission?: "accessibility" | "screen_recording";
    timeoutMs?: number;
  }) {
    return sendCuaDaemonRequest<CuaDaemonPermissionPromptResult>(
      this.endpoint,
      {
        method: "request_permissions",
        ...(options?.permission
          ? { args: { permission: options.permission } }
          : {}),
      },
      options?.timeoutMs !== undefined
        ? { timeoutMs: options.timeoutMs }
        : undefined,
    );
  }
}
