import {
  type AcpInitializeResult,
  type AcpRpcError,
  type AcpRpcId,
  type AcpRpcResponse,
  acpInitializeResultSchema,
} from "@kenfutwork/shared";
import { AcpError } from "./types.js";

/**
 * ACP JSON-RPC 2.0 信封与错误码（只组合，不复制 shared 的契约结构）。
 *
 * 错误码遵循 JSON-RPC 2.0 规范；`-32000` 一档留给本代理的应用错误（会话不存在、
 * 运行启动失败等），客户端据此区分「请求本身不合法」与「请求合法但业务拒绝」。
 */

/** 协议版本：本机只声明 ACP v1，接受之后版本的客户端按 v1 前向兼容。 */
export const ACP_PROTOCOL_VERSION = 1;

export const ACP_ERROR_CODES = {
  /** 请求信封不是合法 JSON-RPC 2.0（缺 jsonrpc/method 或类型不符）。 */
  invalidRequest: -32600,
  /** 方法名未实现。 */
  methodNotFound: -32601,
  /** 方法存在但参数不合法。 */
  invalidParams: -32602,
  /** 服务端内部错误（宿主抛出未预期异常）。 */
  internalError: -32603,
  /** 应用错误：会话不存在、不属于当前实例、运行启动失败。 */
  application: -32000,
  /** 同一会话上一轮提示仍在运行。 */
  promptInFlight: -32002,
} as const;

/** 本机实现的方法名；其他方法一律 `-32601`。 */
export const ACP_METHODS = {
  initialize: "initialize",
  sessionNew: "session/new",
  sessionPrompt: "session/prompt",
  sessionCancel: "session/cancel",
} as const;

export type AcpMethod = (typeof ACP_METHODS)[keyof typeof ACP_METHODS];

export const ACP_METHOD_NAMES: readonly string[] = Object.values(ACP_METHODS);

/** 协商协议版本：拒绝非法版本号，其余一律回 v1（本机只实现 v1）。 */
export function negotiateProtocolVersion(clientVersion: number): number {
  if (!Number.isSafeInteger(clientVersion) || clientVersion < 1)
    throw new AcpError(
      ACP_ERROR_CODES.invalidParams,
      `不支持的 ACP 协议版本：${String(clientVersion)}。`,
    );
  return ACP_PROTOCOL_VERSION;
}

/** 本代理声明的能力（`initialize` 结果）。 */
export function initializeResult(input: {
  agentName: string;
  agentVersion: string;
}): AcpInitializeResult {
  return acpInitializeResultSchema.parse({
    protocolVersion: ACP_PROTOCOL_VERSION,
    agentCapabilities: {
      // 外部客户端会话由客户端自己持有历史；本机不提供 `session/load` 回放。
      loadSession: false,
      // 本批只接受文本提示；图片/音频/嵌入式上下文如实声明为不支持。
      promptCapabilities: {
        image: false,
        audio: false,
        embeddedContext: false,
      },
    },
    agentInfo: { name: input.agentName, version: input.agentVersion },
    // 本机接入用一次性凭据/HttpOnly 会话，没有 ACP 内的登录方法。
    authMethods: [],
  });
}

export function jsonRpcResult(id: AcpRpcId, result: unknown): AcpRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

export function jsonRpcError(
  id: AcpRpcId | null,
  error: AcpRpcError,
): AcpRpcResponse {
  return { jsonrpc: "2.0", id, error };
}

/** 把协议/宿主异常归一成 JSON-RPC 错误对象；未预期异常按内部错误回报。 */
export function toRpcError(error: unknown): AcpRpcError {
  if (error instanceof AcpError)
    return { code: error.code, message: error.message };
  if (error instanceof Error)
    return {
      code: ACP_ERROR_CODES.internalError,
      message: `ACP 处理失败：${error.message}`,
    };
  return { code: ACP_ERROR_CODES.internalError, message: "ACP 处理失败。" };
}
